import { GoogleGenerativeAI } from "@google/generative-ai";
import {
  CLASSES,
  PACKAGES,
  PAYMENT_METHODS,
  inferClassByWeekday,
  snapHourToSchedule,
  weekdayLabel,
  type Channel,
} from "./catalog";
import { getMexicoToday } from "./dates";
import type { ParsedAction, ParseResult } from "./types";

const genAI = new GoogleGenerativeAI(process.env.GOOGLE_AI_API_KEY!);

/**
 * Prompt del sistema. Pasamos el catálogo completo de Force como
 * fuente de verdad para que Gemini sepa qué valores son válidos.
 */
const SYSTEM_PROMPT = `Eres el parser de mensajes de Force Pilates Studio.

Tu trabajo: leer un mensaje en español que la dueña reenvió al bot, identificar
una de tres intenciones (cliente, membresía, reserva) y extraer los datos
estructurados. Devuelves SIEMPRE un JSON válido — sin texto antes ni después.

## CATÁLOGO DE FORCE (fuente de verdad)

Paquetes válidos (usa exactamente estos strings):
${PACKAGES.map((p) => `  - "${p}"`).join("\n")}

Clases válidas (usa exactamente estos strings):
${CLASSES.map((c) => `  - "${c}"`).join("\n")}

Métodos de pago válidos:
${PAYMENT_METHODS.map((m) => `  - "${m}"`).join("\n")}

## INTENTS

### "cliente" — agregar cliente nuevo
Disparadores típicos: "agrego tu usuario", "agrega a", "creo el perfil de"
Campos: nombre, apellido, email

### "membresia" — vender paquete a un cliente
Disparadores: "te agrego un paquete", "compra paquete", "le pongo membresía"
Campos: cliente_nombre (full name como aparece en el msg), paquete, precio
(número, sin signo de pesos), metodo_pago

### "reserva" — reservar clase específica
Disparadores: "te agendo", "le aparto", "reservo"
Campos: cliente_nombre, clase, fecha, hora

## REGLAS IMPORTANTES

1. **paquete**: si el mensaje menciona un número de clases que NO está en
   catálogo (ej: "10 clases"), guarda lo crudo en \`paquete_raw\` y deja
   \`paquete\` en null. Lo mismo para "clase" → \`clase_raw\`.

2. **fecha**: convierte a formato ISO YYYY-MM-DD. Si dice "hoy", "mañana",
   "el viernes", interpretar relativo a la fecha actual que te paso.
   Si no hay fecha clara, deja null.

3. **hora**: formato 24h "HH:mm". Convierte "6 pm" → "18:00", "9 am" → "09:00".

4. **email**: extrae solo si está explícito en el mensaje.

5. **warnings**: array de strings con cualquier ambigüedad o dato faltante
   relevante. Ejemplos: "falta apellido", "10 clases no es un paquete válido",
   "Reformer Flow no está en el catálogo", "fecha ambigua".

6. **Si el mensaje no encaja en ningún intent**, devuelve:
   { "intent": "unknown", "reason": "..." }

## FORMATO DE SALIDA (estricto)

Para cliente:
{
  "intent": "cliente",
  "data": { "nombre": "Pablo", "apellido": "Fernández", "email": "pablo@gmail.com" },
  "warnings": []
}

Para membresía:
{
  "intent": "membresia",
  "data": {
    "cliente_nombre": "Mariana López",
    "paquete": "12 Sesiones",
    "paquete_raw": null,
    "precio": null,
    "metodo_pago": "Transferencia"
  },
  "warnings": ["precio no especificado"]
}

Para reserva:
{
  "intent": "reserva",
  "data": {
    "cliente_nombre": "Renata Sada",
    "clase": "Mat Pilates",
    "clase_raw": null,
    "fecha": "2026-05-15",
    "hora": "18:00"
  },
  "warnings": []
}

Responde SOLO con el JSON.`;

const model = genAI.getGenerativeModel({
  model: "gemini-2.5-flash",
  systemInstruction: SYSTEM_PROMPT,
  generationConfig: {
    responseMimeType: "application/json",
    temperature: 0.1,
  },
});

/**
 * Detecta si un error de Gemini es transitorio (vale la pena reintentar)
 * vs permanente (input inválido, auth, etc).
 *
 * Transitorios: 5xx, 429 rate limit, network errors sin status.
 * Permanentes: 4xx que NO sean 429 (400 bad request, 401 auth, 403 forbidden).
 */
function isTransientError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const message = err.message || "";

  // El SDK de @google/generative-ai pone el status en el message
  // como "[503 Service Unavailable]" o similar.
  const statusMatch = message.match(/\[(\d{3})/);
  const status = statusMatch ? parseInt(statusMatch[1], 10) : null;

  if (status !== null) {
    return status >= 500 || status === 429;
  }

  // Sin status explícito: probable network error (fetch failed, timeout, etc).
  const networkSignals = [
    "fetch failed",
    "ECONNRESET",
    "ETIMEDOUT",
    "ENOTFOUND",
    "timeout",
    "aborted",
  ];
  return networkSignals.some((sig) => message.toLowerCase().includes(sig.toLowerCase()));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Llama a Gemini con hasta 3 intentos, backoff exponencial 1s/2s/4s.
 * Solo reintenta errores transitorios — los permanentes los relanza inmediato.
 */
async function generateWithRetry(userPrompt: string): Promise<string> {
  const delays = [1000, 2000, 4000];
  let lastErr: unknown;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await model.generateContent(userPrompt);
      if (attempt > 0) {
        console.log(`[parser] OK en intento ${attempt + 1}`);
      }
      return result.response.text().trim();
    } catch (err) {
      lastErr = err;
      const transient = isTransientError(err);
      console.warn(
        `[parser] intento ${attempt + 1}/3 falló (transient=${transient}):`,
        (err as Error).message
      );
      if (!transient || attempt === 2) {
        throw err;
      }
      await sleep(delays[attempt]);
    }
  }

  throw lastErr;
}

/**
 * Si la reserva no trae clase explícita (Gemini no la extrajo y el usuario
 * tampoco escribió algo que cayera en `clase_raw`), poblar `clase` con la
 * que corresponde al día de la semana de `fecha` según WEEKLY_SCHEDULE.
 *
 * Casos:
 * - clase ya viene: respeta y no toca nada.
 * - clase_raw viene (usuario mencionó algo fuera de catálogo): respeta el
 *   intent del usuario, NO override.
 * - fecha cae en domingo: no hay clases — deja clase=null y agrega warning.
 * - fecha ausente: no se puede inferir.
 */
function applyDefaultClassByWeekday(parsed: ParsedAction): void {
  if (parsed.type !== "reserva") return;
  const data = parsed.data as Record<string, unknown>;

  const claseExisting = typeof data.clase === "string" ? data.clase.trim() : "";
  const claseRaw = typeof data.clase_raw === "string" ? data.clase_raw.trim() : "";
  const fecha = typeof data.fecha === "string" ? data.fecha.trim() : "";

  if (claseExisting || claseRaw || !fecha) return;

  const inferred = inferClassByWeekday(fecha);
  if (inferred) {
    data.clase = inferred;
    const day = weekdayLabel(fecha);
    parsed.warnings = [
      ...(parsed.warnings ?? []),
      `Clase auto-seleccionada por día${day ? ` (${day} → ${inferred})` : ""}`,
    ];
  } else {
    const day = weekdayLabel(fecha);
    if (day === "domingo") {
      parsed.warnings = [
        ...(parsed.warnings ?? []),
        "No hay clases los domingos — revisa la fecha",
      ];
    }
  }
}

/**
 * Snapea la hora de una reserva al horario real de Force.
 *
 * Gemini suele convertir "9" → "09:00", pero Force ofrece "09:15", no "09:00".
 * Acá detectamos ese mismatch y corregimos. Si la hora no aplica al día
 * (ej: "16:00" en lunes, que solo abre tarde a partir de 17:00), agregamos
 * un warning para que Fátima lo revise.
 *
 * Solo corre para reservas con `hora` y `fecha` válidas.
 */
function applyHourSnap(parsed: ParsedAction): void {
  if (parsed.type !== "reserva") return;
  const data = parsed.data as Record<string, unknown>;
  const hora = typeof data.hora === "string" ? data.hora.trim() : "";
  const fecha = typeof data.fecha === "string" ? data.fecha.trim() : "";
  if (!hora || !fecha) return;

  const { resolved, snapped, matched } = snapHourToSchedule(fecha, hora);

  if (!matched) {
    // La HH no existe en el horario del día (probable que Fátima se equivocó
    // o que la fecha sea otra). Dejamos la hora original y avisamos.
    const day = weekdayLabel(fecha);
    parsed.warnings = [
      ...(parsed.warnings ?? []),
      `Hora ${hora} no coincide con el horario${day ? ` de ${day}` : ""}`,
    ];
    return;
  }

  if (snapped && resolved !== hora) {
    data.hora = resolved;
    parsed.warnings = [
      ...(parsed.warnings ?? []),
      `Hora ajustada al horario (${hora} → ${resolved})`,
    ];
  }
}

export async function parseMessage(
  rawMessage: string,
  channel: Channel,
  // OJO: usar getMexicoToday() — `toISOString().slice(0,10)` da fecha UTC,
  // que en Vercel (UTC) rueda al día siguiente desde las 18:00 MX y mueve
  // "mañana" un día. Ver src/lib/dates.ts.
  todayISO: string = getMexicoToday()
): Promise<ParseResult> {
  const userPrompt = `Fecha actual: ${todayISO}
Canal: ${channel}

Mensaje a parsear:
"""
${rawMessage}
"""`;

  const rawText = await generateWithRetry(userPrompt);

  let parsed: ParsedAction | null = null;
  let intent: ParseResult["intent"] = "unknown";

  try {
    const obj = JSON.parse(rawText);
    if (
      obj.intent === "cliente" ||
      obj.intent === "membresia" ||
      obj.intent === "reserva"
    ) {
      intent = obj.intent;
      parsed = {
        type: obj.intent,
        data: obj.data,
        warnings: Array.isArray(obj.warnings) ? obj.warnings : [],
      } as ParsedAction;

      // Post-procesamiento de reservas:
      //   1. Inferir clase por día de la semana si no vino explícita.
      //   2. Snapear la hora al horario real de Force ("9" → "09:15").
      if (parsed.type === "reserva") {
        applyDefaultClassByWeekday(parsed);
        applyHourSnap(parsed);
      }
    }
  } catch (err) {
    console.error("Parser JSON error:", err, "raw:", rawText);
  }

  return {
    intent,
    parsed,
    rawMessage,
    channel,
    rawResponse: rawText,
  };
}
