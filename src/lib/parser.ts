import { GoogleGenerativeAI } from "@google/generative-ai";
import {
  CLASSES,
  PACKAGES,
  PAYMENT_METHODS,
  getDefaultPrice,
  inferClassByWeekday,
  normalizePackageName,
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
una de CUATRO intenciones (cliente, membresía, reserva, combo) y extraer los
datos estructurados. Devuelves SIEMPRE un JSON válido — sin texto antes ni
después.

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

### "membresia" — vender paquete a un cliente EXISTENTE
Disparadores: "te agrego un paquete", "compra paquete", "le pongo membresía"
Campos: cliente_nombre (full name como aparece en el msg), paquete, precio
(número, sin signo de pesos), metodo_pago

### "reserva" — reservar clase específica para cliente EXISTENTE
Disparadores: "te agendo", "le aparto", "reservo"
Campos: cliente_nombre, clase, fecha, hora

### "combo" — varias acciones encadenadas en un solo mensaje

Existen 3 variantes ("kind"). Detéctalas por las señales del mensaje:

- **kind="cliente+membresia+reserva"** — cliente NUEVO + paquete + reserva.
  Señales: EMAIL explícito + mención de PAQUETE + FECHA u HORA.
  Ej: "Crear cuenta Melania Hernández melania@x.com membresía Sesión Prueba
  transferencia, agenda hoy 6pm".

- **kind="cliente+membresia"** — cliente NUEVO + paquete, SIN agendar.
  Señales: EMAIL explícito + mención de PAQUETE, pero NO hay fecha ni hora
  de reserva. Ej: "Crear cuenta Ana ana@x.com con 4 sesiones, paga
  transferencia". Usa esta variante cuando claramente no se está agendando.

- **kind="membresia+reserva"** — cliente EXISTENTE + paquete + reserva.
  Señales: nombre referencial (sin EMAIL nuevo) + mención de PAQUETE + FECHA
  u HORA. Ej: "Agrega 4 sesiones a Mariana López y agéndala mañana 10am" o
  "a Renata le pongo Ilimitado y la apunto al sábado 10am".
  En esta variante NO hay campo \`cliente\`. Solo \`cliente_nombre\` (texto crudo
  a resolver contra la BD), igual que en membresía/reserva standalone.

Si el mensaje NO encaja en ninguna de estas 3 combinaciones, NO uses combo —
parsea como acción standalone (cliente, membresia o reserva).

## REGLAS IMPORTANTES

1. **paquete**: si el mensaje menciona un número de clases que NO está en
   catálogo (ej: "10 clases"), guarda lo crudo en \`paquete_raw\` y deja
   \`paquete\` en null. Lo mismo para "clase" → \`clase_raw\`.

   **Alias importante:** "Sesión Prueba" es el paquete de prueba ($150).
   Cualquier mención de "clase prueba", "clase de prueba", "sesión prueba"
   o simplemente "prueba" (sin número de sesiones) → \`paquete: "Sesión Prueba"\`.
   Force solo tiene UN paquete de prueba — no preguntes ni dudes.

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

## INPUT DE AUDIO (notas de voz)

Si el input es un AUDIO (no texto), primero transcríbelo mentalmente al
español, luego aplica las mismas reglas de arriba para extraer el JSON.

Cuando el input sea audio, AÑADE en el JSON top-level un campo
\`transcript\` (string) con la transcripción LITERAL de lo que dijo la
persona — sin reescribir ni resumir. Si no hubo voz inteligible, deja
\`transcript: null\` y devuelve intent="unknown" con reason explicando que
el audio no era inteligible.

Para inputs de texto, NO incluyas el campo \`transcript\` (o ponlo null).

## FORMATO DE SALIDA (estricto)

Para cliente:
{
  "intent": "cliente",
  "data": { "nombre": "Pablo", "apellido": "Fernández", "email": "pablo.fernandez@example.com" },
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

Para combo (3 variantes — ajusta \`kind\` y omite el sub-objeto que no aplique):

kind="cliente+membresia+reserva":
{
  "intent": "combo",
  "data": {
    "kind": "cliente+membresia+reserva",
    "cliente":   { "nombre": "Melania", "apellido": "Hernández", "email": "melania@x.com" },
    "membresia": { "paquete": "Sesión Prueba", "paquete_raw": null, "precio": null, "metodo_pago": "Transferencia" },
    "reserva":   { "clase": null, "clase_raw": null, "fecha": "2026-05-27", "hora": "18:00" }
  },
  "warnings": []
}

kind="cliente+membresia":
{
  "intent": "combo",
  "data": {
    "kind": "cliente+membresia",
    "cliente":   { "nombre": "Ana", "apellido": "García", "email": "ana@x.com" },
    "membresia": { "paquete": "4 Sesiones", "paquete_raw": null, "precio": null, "metodo_pago": "Transferencia" }
  },
  "warnings": []
}

kind="membresia+reserva":
{
  "intent": "combo",
  "data": {
    "kind": "membresia+reserva",
    "cliente_nombre": "Mariana López",
    "membresia": { "paquete": "4 Sesiones", "paquete_raw": null, "precio": null, "metodo_pago": "Transferencia" },
    "reserva":   { "clase": null, "clase_raw": null, "fecha": "2026-05-28", "hora": "10:00" }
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
 * Tipo de input para Gemini: o un string (texto plano) o un array de parts
 * (cuando hay audio inline). Usamos `unknown` interno para no acoplar al
 * tipo exacto del SDK.
 */
type GeminiInput = string | unknown[];

/**
 * Llama a Gemini con hasta 3 intentos, backoff exponencial 1s/2s/4s.
 * Solo reintenta errores transitorios — los permanentes los relanza inmediato.
 *
 * Acepta tanto string (texto) como array de parts (audio inline + texto).
 */
async function generateWithRetry(input: GeminiInput): Promise<string> {
  const delays = [1000, 2000, 4000];
  let lastErr: unknown;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // El SDK acepta string | Content[] en generateContent. Cuando input es
      // string es text-only; cuando es array, son parts (inline data + text).
      const result = await model.generateContent(
        input as Parameters<typeof model.generateContent>[0]
      );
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
/**
 * Helper genérico: aplica defaults de clase a un sub-objeto `reserva` con
 * shape { clase, clase_raw, fecha, hora }. Usado tanto por reservas standalone
 * como por sub-reserva dentro de un combo.
 *
 * Devuelve los warnings nuevos que generó, para que el caller los acumule en
 * el campo `warnings` de la acción padre.
 */
function applyDefaultClassToReservaData(
  data: Record<string, unknown>
): string[] {
  const warnings: string[] = [];
  const claseExisting = typeof data.clase === "string" ? data.clase.trim() : "";
  const claseRaw = typeof data.clase_raw === "string" ? data.clase_raw.trim() : "";
  const fecha = typeof data.fecha === "string" ? data.fecha.trim() : "";

  if (claseExisting || claseRaw || !fecha) return warnings;

  const inferred = inferClassByWeekday(fecha);
  if (inferred) {
    data.clase = inferred;
    const day = weekdayLabel(fecha);
    warnings.push(
      `Clase auto-seleccionada por día${day ? ` (${day} → ${inferred})` : ""}`
    );
  } else {
    const day = weekdayLabel(fecha);
    if (day === "domingo") {
      warnings.push("No hay clases los domingos — revisa la fecha");
    }
  }
  return warnings;
}

/** Misma lógica que applyDefaultClassToReservaData pero para hour-snap. */
function applyHourSnapToReservaData(data: Record<string, unknown>): string[] {
  const warnings: string[] = [];
  const hora = typeof data.hora === "string" ? data.hora.trim() : "";
  const fecha = typeof data.fecha === "string" ? data.fecha.trim() : "";
  if (!hora || !fecha) return warnings;

  const { resolved, snapped, matched } = snapHourToSchedule(fecha, hora);

  if (!matched) {
    const day = weekdayLabel(fecha);
    warnings.push(
      `Hora ${hora} no coincide con el horario${day ? ` de ${day}` : ""}`
    );
    return warnings;
  }

  if (snapped && resolved !== hora) {
    data.hora = resolved;
    warnings.push(`Hora ajustada al horario (${hora} → ${resolved})`);
  }
  return warnings;
}

/**
 * Si la membresía trae `paquete` fuera de catálogo o vacío, intenta resolver
 * desde `paquete_raw` (o desde el propio `paquete` mal escrito) usando los
 * aliases de PACKAGE_ALIASES (ej: "Clase prueba" → "Sesión Prueba"). Es
 * defensa-en-profundidad: incluso si Gemini ignora la regla del prompt y deja
 * "Clase prueba" en raw, acá lo canonizamos para que aplique precio default
 * y se pueda confirmar sin que Fátima escriba el paquete a mano.
 */
function applyPackageAliasToMembresiaData(
  data: Record<string, unknown>
): string[] {
  const warnings: string[] = [];
  const current = typeof data.paquete === "string" ? data.paquete.trim() : "";
  const raw = typeof data.paquete_raw === "string" ? data.paquete_raw.trim() : "";

  // Si paquete ya es canónico válido, nada que hacer.
  if (current && PACKAGES.includes(current as (typeof PACKAGES)[number])) {
    return warnings;
  }

  // Intentar normalizar: primero el `paquete` mal escrito, luego `paquete_raw`.
  const candidate = normalizePackageName(current) ?? normalizePackageName(raw);
  if (!candidate) return warnings;

  data.paquete = candidate;
  data.paquete_raw = null;
  // Solo warnear si la fuente del match fue un alias (no si ya venía bien).
  if (current.toLowerCase() !== candidate.toLowerCase()) {
    warnings.push(`Paquete reconocido como "${candidate}"`);
  }
  return warnings;
}

/** Misma lógica de default price, pero sobre un sub-objeto membresía genérico. */
function applyDefaultPriceToMembresiaData(
  data: Record<string, unknown>
): string[] {
  const warnings: string[] = [];
  const paquete = typeof data.paquete === "string" ? data.paquete.trim() : "";
  if (!paquete) return warnings;

  const precioExisting = data.precio;
  const hasPrice =
    typeof precioExisting === "number" ||
    (typeof precioExisting === "string" && precioExisting.trim() !== "");
  if (hasPrice) return warnings;

  const defaultPrice = getDefaultPrice(paquete);
  if (defaultPrice == null) return warnings;

  data.precio = defaultPrice;
  warnings.push(`Precio default aplicado ($${defaultPrice})`);
  return warnings;
}

function applyDefaultClassByWeekday(parsed: ParsedAction): void {
  if (parsed.type !== "reserva") return;
  const data = parsed.data as Record<string, unknown>;
  const w = applyDefaultClassToReservaData(data);
  if (w.length) parsed.warnings = [...(parsed.warnings ?? []), ...w];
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
  const w = applyHourSnapToReservaData(data);
  if (w.length) parsed.warnings = [...(parsed.warnings ?? []), ...w];
}

/**
 * Si la membresía trae paquete válido pero no precio, lo poblamos con el
 * default de catálogo (PACKAGE_PRICES). Esto evita que Fátima tenga que
 * escribir el monto a mano en /bandeja cuando Force cobra el estándar.
 *
 * Casos:
 *  - precio ya viene (parseado del mensaje, ej: "1200 por 4 sesiones"):
 *    respetar siempre — el cliente pudo haber recibido descuento.
 *  - paquete null o fuera de catálogo (paquete_raw): no podemos saber
 *    el precio default — dejamos null para que Fátima decida.
 *  - paquete válido + precio null: autopoblar + warning visible.
 */
function applyDefaultPrice(parsed: ParsedAction): void {
  if (parsed.type !== "membresia") return;
  const data = parsed.data as Record<string, unknown>;
  // Canonizar alias antes de buscar precio default — "Clase prueba" debe
  // resolver a "Sesión Prueba" antes de aplicar PACKAGE_PRICES.
  const aliasWarnings = applyPackageAliasToMembresiaData(data);
  const priceWarnings = applyDefaultPriceToMembresiaData(data);
  const w = [...aliasWarnings, ...priceWarnings];
  if (w.length) parsed.warnings = [...(parsed.warnings ?? []), ...w];
}

/**
 * Aplica TODOS los post-procesamientos a un combo:
 *  - precio default a la sub-membresía
 *  - clase por día a la sub-reserva
 *  - hour-snap a la sub-reserva
 *
 * Cada helper devuelve warnings que acumulamos en `parsed.warnings`. Esto
 * mantiene un solo array de warnings visible en la card combo.
 */
/**
 * Saneador del `kind` que Gemini devuelve. Si no vino o es desconocido,
 * lo inferimos de los datos: presencia de email + reserva define la variante.
 * El backend depende de `kind` para ramificar — sin esto, una respuesta
 * sucia del LLM rompería el flow.
 */
function ensureComboKind(parsed: ParsedAction): void {
  if (parsed.type !== "combo") return;
  const data = parsed.data as Record<string, unknown>;
  const validKinds = [
    "cliente+membresia",
    "membresia+reserva",
    "cliente+membresia+reserva",
  ];
  if (typeof data.kind === "string" && validKinds.includes(data.kind)) {
    return; // ya viene bien
  }
  const cliente = data.cliente as { email?: string | null } | undefined;
  const tieneCliente = Boolean(cliente?.email);
  const reserva = data.reserva as { fecha?: string | null; hora?: string | null } | undefined;
  const tieneReserva = Boolean(reserva && (reserva.fecha || reserva.hora));

  let inferred = "cliente+membresia+reserva"; // caso histórico (default seguro)
  if (tieneCliente && !tieneReserva) inferred = "cliente+membresia";
  else if (!tieneCliente && tieneReserva) inferred = "membresia+reserva";
  else if (tieneCliente && tieneReserva) inferred = "cliente+membresia+reserva";

  data.kind = inferred;
  parsed.warnings = [
    ...(parsed.warnings ?? []),
    `kind inferido (${inferred}) — Gemini lo omitió`,
  ];
}

function applyComboPostProcessing(parsed: ParsedAction): void {
  if (parsed.type !== "combo") return;
  const data = parsed.data as {
    cliente?: Record<string, unknown>;
    membresia?: Record<string, unknown>;
    reserva?: Record<string, unknown>;
  };

  const warnings: string[] = [];
  if (data.membresia) {
    // Canonizar alias antes de aplicar precio (ver applyDefaultPrice).
    warnings.push(...applyPackageAliasToMembresiaData(data.membresia));
    warnings.push(...applyDefaultPriceToMembresiaData(data.membresia));
  }
  if (data.reserva) {
    warnings.push(...applyDefaultClassToReservaData(data.reserva));
    warnings.push(...applyHourSnapToReservaData(data.reserva));
  }
  if (warnings.length) {
    parsed.warnings = [...(parsed.warnings ?? []), ...warnings];
  }
}

/**
 * Toma la respuesta cruda de Gemini, la deserializa y aplica todo el
 * post-procesamiento (alias de paquete, precio default, clase por día,
 * snap de hora, kind del combo). Compartido entre el flow de texto y el
 * de audio para que ambos generen el mismo shape.
 *
 * Devuelve `intent`, `parsed` y el `transcript` (solo presente cuando el
 * input original fue audio — Gemini incluye ese campo top-level).
 */
function parseGeminiResponse(rawText: string): {
  intent: ParseResult["intent"];
  parsed: ParsedAction | null;
  transcript: string | null;
} {
  let parsed: ParsedAction | null = null;
  let intent: ParseResult["intent"] = "unknown";
  let transcript: string | null = null;

  try {
    const obj = JSON.parse(rawText);

    if (typeof obj.transcript === "string" && obj.transcript.trim()) {
      transcript = obj.transcript.trim();
    }

    if (
      obj.intent === "cliente" ||
      obj.intent === "membresia" ||
      obj.intent === "reserva" ||
      obj.intent === "combo"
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

      // Post-procesamiento de membresías:
      //   1. Autopoblar precio default por paquete si no vino del mensaje.
      if (parsed.type === "membresia") {
        applyDefaultPrice(parsed);
      }

      // Post-procesamiento de combos: aplica defaults de precio + clase + hora
      // a las sub-secciones membresia y reserva, igual que se haría si vinieran
      // como acciones standalone. Antes, sanea el `kind` por si Gemini lo
      // omitió — inferimos por presencia de email + reserva.
      if (parsed.type === "combo") {
        ensureComboKind(parsed);
        applyComboPostProcessing(parsed);
      }
    }
  } catch (err) {
    console.error("Parser JSON error:", err, "raw:", rawText);
  }

  return { intent, parsed, transcript };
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
  const { intent, parsed, transcript } = parseGeminiResponse(rawText);

  return {
    intent,
    parsed,
    rawMessage,
    channel,
    rawResponse: rawText,
    transcript,
  };
}

/**
 * Variante de `parseMessage` para notas de voz. Manda el audio inline a
 * Gemini multimodal y le pide transcribir + parsear en una sola llamada.
 *
 * Gemini 2.5 Flash acepta audio nativo vía `inlineData`. Mime types
 * soportados incluyen audio/ogg (formato de WhatsApp voice notes),
 * audio/mpeg, audio/wav, audio/mp4. WhatsApp manda voice notes como
 * audio/ogg; codecs=opus — Gemini lo digiere directamente.
 *
 * Devuelve el mismo shape que parseMessage pero con:
 *  - `rawMessage` = la transcripción literal (lo que el resto del flow va
 *    a guardar en la columna raw_message de pending_actions).
 *  - `transcript` = misma transcripción (para que el caller no tenga que
 *    distinguir de dónde vino).
 *
 * Si Gemini no pudo transcribir (audio ininteligible), `rawMessage` queda
 * vacío y `intent` viene como "unknown". El webhook decide qué hacer.
 */
export async function parseAudioMessage(
  audio: Buffer,
  mimeType: string,
  channel: Channel,
  todayISO: string = getMexicoToday()
): Promise<ParseResult> {
  const userPromptText = `Fecha actual: ${todayISO}
Canal: ${channel}

El input es una NOTA DE VOZ. Transcríbela y parseála siguiendo las reglas
del sistema. Devuelve un único JSON con \`transcript\` (string literal) y
los campos normales del intent.`;

  // El SDK acepta un array de parts en generateContent. inlineData requiere
  // data en base64 — convertimos el Buffer directamente.
  const parts = [
    {
      inlineData: {
        mimeType,
        data: audio.toString("base64"),
      },
    },
    { text: userPromptText },
  ];

  const rawText = await generateWithRetry(parts);
  const { intent, parsed, transcript } = parseGeminiResponse(rawText);

  return {
    intent,
    parsed,
    // rawMessage = transcripción cuando el origen es audio. Si no hubo
    // transcripción, dejamos un placeholder para que la UI pueda mostrar
    // algo legible aun en error.
    rawMessage: transcript ?? "(audio sin transcripción)",
    channel,
    rawResponse: rawText,
    transcript,
  };
}
