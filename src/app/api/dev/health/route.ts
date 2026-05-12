import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * GET /api/dev/health
 * Verifica env vars + conectividad real a Supabase (service role).
 */
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const gemini = process.env.GOOGLE_AI_API_KEY ?? "";

  // ── Diagnóstico Supabase ──────────────────────────────────────────────────
  let supabaseDiag: Record<string, unknown> = { tested: false };
  try {
    const supabase = createServiceClient();
    const { data, error, count } = await supabase
      .from("pending_actions")
      .select("id, status, type, created_at", { count: "exact" })
      .eq("status", "pending")
      .order("created_at", { ascending: false })
      .limit(3);

    if (error) {
      supabaseDiag = {
        tested: true,
        ok: false,
        error: error.message,
        code: error.code,
        hint: error.hint,
      };
    } else {
      supabaseDiag = {
        tested: true,
        ok: true,
        pendingCount: count,
        top3: data ?? [],
      };
    }
  } catch (err) {
    supabaseDiag = {
      tested: true,
      ok: false,
      threw: err instanceof Error ? err.message : String(err),
    };
  }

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
    supabase_service_query: supabaseDiag,
  });
}
