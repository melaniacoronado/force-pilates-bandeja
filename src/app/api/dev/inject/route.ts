import { NextRequest, NextResponse } from "next/server";
import { parseMessage } from "@/lib/parser";
import { createServiceClient } from "@/lib/supabase/server";
import type { Channel } from "@/lib/catalog";

/**
 * POST /api/dev/inject
 * Endpoint de DESARROLLO — simula un reenvío de WhatsApp/IG.
 * Parsea el mensaje y lo inserta en pending_actions.
 *
 * Body: { message: string, channel?: "whatsapp" | "instagram" }
 *
 * Útil para probar la bandeja sin tener WhatsApp configurado.
 * BORRAR cuando vayamos a producción.
 */
export async function POST(req: NextRequest) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json(
      { error: "Disabled in production" },
      { status: 404 }
    );
  }

  try {
    const body = await req.json();
    const message = String(body.message ?? "").trim();
    const channel = (body.channel ?? "whatsapp") as Channel;

    if (!message) {
      return NextResponse.json({ error: "Falta 'message'" }, { status: 400 });
    }

    const result = await parseMessage(message, channel);
    const supabase = createServiceClient();

    if (result.intent === "unknown" || !result.parsed) {
      const { data, error } = await supabase
        .from("pending_actions")
        .insert({
          type: "cliente",
          channel,
          raw_message: message,
          parsed_data: { rawResponse: result.rawResponse },
          warnings: ["intent no reconocido"],
          status: "error",
        })
        .select()
        .single();

      return NextResponse.json({ ok: false, intent: "unknown", inserted: data, error });
    }

    const { data, error } = await supabase
      .from("pending_actions")
      .insert({
        type: result.parsed.type,
        channel,
        raw_message: message,
        parsed_data: result.parsed.data,
        warnings: result.parsed.warnings,
        status: "pending",
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, intent: result.intent, inserted: data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
