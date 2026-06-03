import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { parseMessage, parseAudioMessage } from "@/lib/parser";
import { downloadWhatsAppMedia } from "@/lib/whatsapp/media";
import { createServiceClient } from "@/lib/supabase/server";
import { sendPushToFatima, buildPushBody } from "@/lib/push";
import type { ParseResult } from "@/lib/types";

/**
 * GET — handshake de Meta para verificar el webhook.
 * Meta pega esta URL con ?hub.mode=subscribe&hub.verify_token=XXX&hub.challenge=YYY
 * y debe devolverse el challenge si el token coincide.
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return new NextResponse(challenge, { status: 200 });
  }

  return new NextResponse("Forbidden", { status: 403 });
}

/**
 * POST — recibe los eventos de mensajes entrantes.
 * Estructura típica del payload:
 *   entry[].changes[].value.messages[]
 *   entry[].changes[].value.contacts[]
 */
export async function POST(req: NextRequest) {
  // 1) Validar firma para asegurar que viene de Meta
  const signature = req.headers.get("x-hub-signature-256") ?? "";
  const rawBody = await req.text();

  if (!verifySignature(rawBody, signature)) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  let payload: WhatsAppWebhookPayload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new NextResponse("Bad JSON", { status: 400 });
  }

  // Esperamos el procesamiento porque en Vercel serverless el "fire and forget"
  // puede matar la función antes de terminar. Gemini + Supabase total ~3s,
  // bien dentro del timeout de Meta (~5s).
  try {
    await processPayload(payload);
  } catch (err) {
    console.error("[webhook] processPayload error:", err);
    // Aún devolvemos 200 a Meta para que no reintente — el error queda en logs
  }

  return NextResponse.json({ ok: true });
}

// ──────────────────────────────────────────────────────────────────────────
// Procesamiento async
// ──────────────────────────────────────────────────────────────────────────

async function processPayload(payload: WhatsAppWebhookPayload) {
  const supabase = createServiceClient();
  console.log("[webhook] processing payload, entries:", payload.entry?.length);

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const messages = change.value?.messages ?? [];
      console.log("[webhook] messages in change:", messages.length);

      for (const msg of messages) {
        if (msg.type !== "text" && msg.type !== "audio") {
          console.log("[webhook] skipping unsupported message type:", msg.type);
          continue;
        }

        // Para text: usamos el body directo.
        // Para audio: bajamos la media, llamamos a Gemini multimodal y dejamos
        // que la transcripción funja como raw_message. El handler comparte
        // todo el resto del flow (insert, push, fallback de errores).
        const isVoice = msg.type === "audio";
        let result: ParseResult;
        let rawMessageForInsert: string;

        try {
          if (isVoice) {
            const mediaId = msg.audio?.id;
            if (!mediaId) {
              console.warn("[webhook] audio msg sin id, skipping:", msg.id);
              continue;
            }
            console.log("[webhook] downloading voice note:", mediaId);
            const media = await downloadWhatsAppMedia(mediaId);
            console.log(
              "[webhook] voice note bytes:",
              media.sizeBytes,
              "mime:",
              media.mimeType
            );
            result = await parseAudioMessage(
              media.buffer,
              media.mimeType,
              "whatsapp"
            );
            rawMessageForInsert = result.rawMessage;
            console.log(
              "[webhook] transcript:",
              (result.transcript ?? "").slice(0, 120)
            );
          } else {
            const text = msg.text?.body ?? "";
            if (!text.trim()) continue;
            console.log("[webhook] parsing message:", text.slice(0, 80));
            result = await parseMessage(text, "whatsapp");
            rawMessageForInsert = text;
          }

          console.log("[webhook] parser intent:", result.intent);

          if (result.intent === "unknown" || !result.parsed) {
            // Upsert idempotente: si Meta reintenta y ya existe un row con
            // este msg.id, el insert se ignora silenciosamente.
            const { data: unknownRow, error } = await supabase
              .from("pending_actions")
              .upsert(
                {
                  type: "cliente",
                  channel: "whatsapp",
                  raw_message: rawMessageForInsert,
                  parsed_data: { rawResponse: result.rawResponse },
                  warnings: [
                    isVoice
                      ? "Nota de voz no parseada — revisa la transcripción"
                      : "intent no reconocido",
                  ],
                  status: "error",
                  fitune_error: isVoice
                    ? "Parser no detectó intent en la nota de voz"
                    : "Parser no detectó intent",
                  whatsapp_message_id: msg.id,
                  is_voice_note: isVoice,
                },
                { onConflict: "whatsapp_message_id", ignoreDuplicates: true }
              )
              .select()
              .maybeSingle();

            if (error) {
              console.error("[webhook] insert error (unknown):", error);
            } else if (!unknownRow) {
              console.log("[webhook] duplicate msg.id, skipping (unknown):", msg.id);
            }
            continue;
          }

          const { data, error } = await supabase
            .from("pending_actions")
            .upsert(
              {
                type: result.parsed.type,
                channel: "whatsapp",
                raw_message: rawMessageForInsert,
                parsed_data: result.parsed.data,
                warnings: result.parsed.warnings,
                status: "pending",
                whatsapp_message_id: msg.id,
                is_voice_note: isVoice,
              },
              { onConflict: "whatsapp_message_id", ignoreDuplicates: true }
            )
            .select()
            .maybeSingle();

          if (error) {
            console.error("[webhook] insert error:", error);
          } else if (!data) {
            // Row ya existía (Meta reintentó el webhook). No re-disparamos push.
            console.log("[webhook] duplicate msg.id, skipping push:", msg.id);
          } else {
            console.log("[webhook] inserted pending_action id:", data.id);

            // Push notification a Fátima (best-effort, no bloquea el 200 a Meta)
            try {
              const { title, body } = buildPushBody({
                type: result.parsed.type,
                parsed_data: result.parsed.data as Record<string, unknown>,
              });
              await sendPushToFatima({ title, body, actionId: data.id });
            } catch (pushErr) {
              console.error("[webhook] push error:", pushErr);
            }
          }
        } catch (err) {
          // Llegamos acá si parseMessage agotó sus 3 retries y todavía falla,
          // si el download del audio reventó, o si el insert reventó. Insertamos
          // un row de fallback para que Fátima vea que llegó un mensaje aunque
          // no se haya parseado. El upsert por msg.id evita duplicar si Meta
          // reintenta.
          console.error("[webhook] parser/insert exception:", err);

          const errMsg =
            err instanceof Error ? err.message : "Error desconocido";

          // Para audio fallido, ponemos un placeholder legible en raw_message
          // — sino quedaría vacío y el card no muestra nada.
          const fallbackRaw = isVoice
            ? "(nota de voz no procesada)"
            : msg.text?.body ?? "";

          const { data: fallbackRow, error: fallbackErr } = await supabase
            .from("pending_actions")
            .upsert(
              {
                type: "cliente",
                channel: "whatsapp",
                raw_message: fallbackRaw,
                parsed_data: {},
                warnings: [
                  isVoice
                    ? "Nota de voz no procesada — pídela por texto"
                    : "Parser no disponible — procesa manualmente",
                ],
                status: "error",
                fitune_error: `Parser temporalmente no disponible: ${errMsg.slice(0, 200)}`,
                whatsapp_message_id: msg.id,
                is_voice_note: isVoice,
              },
              { onConflict: "whatsapp_message_id", ignoreDuplicates: true }
            )
            .select()
            .maybeSingle();

          if (fallbackErr) {
            console.error("[webhook] fallback insert error:", fallbackErr);
          } else if (!fallbackRow) {
            console.log("[webhook] duplicate msg.id, skipping fallback push:", msg.id);
          } else {
            console.log("[webhook] fallback row inserted:", fallbackRow.id);

            // También avisar por push para que Fátima sepa que hay algo que revisar
            try {
              await sendPushToFatima({
                title: isVoice ? "Nota de voz sin procesar" : "Mensaje sin procesar",
                body: "El parser falló — revisa la bandeja",
                actionId: fallbackRow.id,
              });
            } catch (pushErr) {
              console.error("[webhook] fallback push error:", pushErr);
            }
          }
        }
      }
    }
  }
}

// ──────────────────────────────────────────────────────────────────────────
// Validación de firma HMAC SHA256 con APP_SECRET
// ──────────────────────────────────────────────────────────────────────────

function verifySignature(rawBody: string, signature: string): boolean {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) {
    // En dev local sin secret configurado, permitimos pasar.
    if (process.env.NODE_ENV !== "production") return true;
    return false;
  }

  const expected =
    "sha256=" +
    crypto.createHmac("sha256", secret).update(rawBody).digest("hex");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expected)
    );
  } catch {
    return false;
  }
}

// ──────────────────────────────────────────────────────────────────────────
// Tipos de Meta WhatsApp Cloud API (subset relevante)
// ──────────────────────────────────────────────────────────────────────────

interface WhatsAppWebhookPayload {
  object: string;
  entry: Array<{
    id: string;
    changes: Array<{
      value: {
        messaging_product: string;
        contacts?: Array<{ profile?: { name?: string }; wa_id: string }>;
        messages?: Array<{
          from: string;
          id: string;
          timestamp: string;
          type: string;
          text?: { body: string };
          audio?: {
            id: string;
            mime_type: string;
            // voice: true para push-to-talk; false para archivo audio adjunto.
            // Tratamos ambos igual.
            voice?: boolean;
            sha256?: string;
          };
        }>;
      };
      field: string;
    }>;
  }>;
}
