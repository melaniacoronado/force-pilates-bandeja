import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * GET /api/dev/page-ssrtest
 * Corre exactamente el mismo código que BandejaPage para diagnosticar
 * si el problema está en el Server Component vs el API route.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const supabase = createServiceClient();

  const { data: pending, error } = await supabase
    .from("pending_actions")
    .select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message, code: error.code }, { status: 500 });
  }

  const counts = (pending ?? []).reduce(
    (acc: Record<string, number>, p: { type: string }) => {
      acc[p.type] = (acc[p.type] ?? 0) + 1;
      acc.total++;
      return acc;
    },
    { cliente: 0, membresia: 0, reserva: 0, total: 0 }
  );

  return NextResponse.json({
    ok: true,
    rowCount: pending?.length ?? 0,
    counts,
    // Solo los primeros 3 para no exponer datos sensibles
    top3: (pending ?? []).slice(0, 3).map((p) => ({
      id: p.id,
      type: p.type,
      status: p.status,
      created_at: p.created_at,
    })),
  });
}
