import { NextResponse } from "next/server";

/**
 * GET /api/dev/health
 * Verifica que las env vars estén cargadas sin exponerlas.
 */
export async function GET() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const gemini = process.env.GOOGLE_AI_API_KEY ?? "";

  return NextResponse.json({
    NEXT_PUBLIC_SUPABASE_URL: {
      set: url.length > 0,
      preview: url ? `${url.slice(0, 30)}...` : "MISSING",
      length: url.length,
      validFormat: /^https:\/\/[a-z0-9]+\.supabase\.co\/?$/i.test(url),
    },
    NEXT_PUBLIC_SUPABASE_ANON_KEY: {
      set: anon.length > 0,
      preview: anon ? `${anon.slice(0, 20)}...${anon.slice(-10)}` : "MISSING",
      length: anon.length,
    },
    SUPABASE_SERVICE_ROLE_KEY: {
      set: service.length > 0,
      preview: service ? `${service.slice(0, 20)}...${service.slice(-10)}` : "MISSING",
      length: service.length,
    },
    GOOGLE_AI_API_KEY: {
      set: gemini.length > 0,
      preview: gemini ? `${gemini.slice(0, 10)}...${gemini.slice(-4)}` : "MISSING",
    },
  });
}
