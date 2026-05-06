import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { parseMessage } from "@/lib/parser";
import { createServiceClient } from "@/lib/supabase/server";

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

  // Acuse de recibo inmediato — Meta marca como fallido si tarda > 5s.
  // Procesamos en segundo plano (fire-and-forget).
  void processPayload(payload).catch((err) =>
    console.error("processPayload error:", err)
  );

  return NextResponse.json({ ok: true });
}

// ──────────────────────────────────────────────────────────────────────────
// Procesamiento async
// ──────────────────────────────────────────────────────────────────────────

async function processPayload(payload: WhatsAppWebhookPayload) {
  const supabase = createServiceClient();

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const messages = change.value?.messages ?? [];

      for (const msg of messages) {
        // Solo procesamos mensajes de texto y forwardeados
        if (msg.type !== "text") continue;
        const text = msg.text?.body ?? "";
        if (!text.trim()) continue;

        try {
          const result = await parseMessage(text, "whatsapp");

          if (result.intent === "unknown" || !result.parsed) {
            // Aún así guardamos para debug / re-procesar luego
            await supabase.from("pending_actions").insert({
              type: "cliente", // placeholder; UI puede filtrar status='error'
              channel: "whatsapp",
              raw_message: text,
              parsed_data: { rawResponse: result.rawResponse },
              warnings: ["intent no reconocido"],
              status: "error",
              fitune_error: "Parser no detectó intent",
            });
            continue;
          }

          await supabase.from("pending_actions").insert({
            type: result.parsed.type,
            channel: "whatsapp",
            raw_message: text,
            parsed_data: result.parsed.data,
            warnings: result.parsed.warnings,
            status: "pending",
          });
        } catch (err) {
          console.error("Error parsing message:", err);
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
        }>;
      };
      field: string;
    }>;
  }>;
}
