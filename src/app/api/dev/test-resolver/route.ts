import { NextRequest, NextResponse } from "next/server";
import { resolveClientByName } from "@/app/bandeja/actions";

/**
 * GET /api/dev/test-resolver?name=Mariana%20Lopez
 * Endpoint de debug para verificar que el resolver de cliente funciona.
 */
export async function GET(req: NextRequest) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Disabled" }, { status: 404 });
  }
  const url = new URL(req.url);
  const name = url.searchParams.get("name") ?? "";

  if (!name) {
    return NextResponse.json({ error: "?name= required" }, { status: 400 });
  }

  const matches = await resolveClientByName(name);
  return NextResponse.json({ name, matches, count: matches.length });
}
