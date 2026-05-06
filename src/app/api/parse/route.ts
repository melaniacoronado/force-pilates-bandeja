import { NextRequest, NextResponse } from "next/server";
import { parseMessage } from "@/lib/parser";
import type { Channel } from "@/lib/catalog";

/**
 * POST /api/parse
 * Endpoint de prueba aislado para iterar sobre el prompt.
 *
 * Body: { message: string, channel?: "whatsapp" | "instagram" }
 * Response: ParseResult
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const message = String(body.message ?? "").trim();
    const channel = (body.channel ?? "whatsapp") as Channel;

    if (!message) {
      return NextResponse.json(
        { error: "Falta el campo 'message'" },
        { status: 400 }
      );
    }

    const result = await parseMessage(message, channel);
    return NextResponse.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
