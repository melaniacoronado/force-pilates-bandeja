import { GoogleGenerativeAI } from "@google/generative-ai";
import { CLASSES, PACKAGES, PAYMENT_METHODS, type Channel } from "./catalog";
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

export async function parseMessage(
  rawMessage: string,
  channel: Channel,
  todayISO: string = new Date().toISOString().slice(0, 10)
): Promise<ParseResult> {
  const userPrompt = `Fecha actual: ${todayISO}
Canal: ${channel}

Mensaje a parsear:
"""
${rawMessage}
"""`;

  const result = await model.generateContent(userPrompt);
  const rawText = result.response.text().trim();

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
