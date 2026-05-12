import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * GET /api/dev/page-ssrtest
 * Diagnóstico exhaustivo — corre la misma query que BandejaPage y compara
 * contra una query sin filtros para detectar rows fantasma.
 */
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const supabase = createServiceClient();

  // Query 1: EXACTAMENTE la misma que BandejaPage
  const { data: filtered, error: filteredErr } = await supabase
    .from("pending_actions")
    .select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  // Query 2: TODOS los rows sin filtro de status, con count exacto
  const { data: all, error: allErr, count: allCount } = await supabase
    .from("pending_actions")
    .select("id, type, status, created_at, raw_message", { count: "exact" })
    .order("created_at", { ascending: false });

  // Query 3: count exacto solo de pending — para detectar si .eq() está perdiendo rows
  const { count: pendingCountExact, error: countErr } = await supabase
    .from("pending_actions")
    .select("*", { count: "exact", head: true })
    .eq("status", "pending");

  if (filteredErr || allErr || countErr) {
    return NextResponse.json(
      {
        ok: false,
        filteredErr: filteredErr?.message,
        allErr: allErr?.message,
        countErr: countErr?.message,
      },
      { status: 500 }
    );
  }

  // Detecta los IDs que SÍ están en DB con status=pending pero NO los devolvió la query con .eq()
  const filteredIds = new Set((filtered ?? []).map((r) => r.id));
  const pendingFromAll = (all ?? []).filter((r) => r.status === "pending");
  const ghostRows = pendingFromAll.filter((r) => !filteredIds.has(r.id));

  // Agrupa por status para ver distribución
  const byStatus = (all ?? []).reduce(
    (acc: Record<string, number>, r) => {
      acc[r.status] = (acc[r.status] ?? 0) + 1;
      return acc;
    },
    {}
  );

  return NextResponse.json({
    ok: true,
    counts: {
      filteredQuery: filtered?.length ?? 0,
      pendingFromAllQuery: pendingFromAll.length,
      pendingCountExact,
      allRows: allCount,
      byStatus,
    },
    // Rows que existen en DB con status=pending pero NO los devuelve .eq("status","pending")
    ghostRows: ghostRows.map((r) => ({
      id: r.id,
      type: r.type,
      status: r.status,
      created_at: r.created_at,
      raw_preview: r.raw_message?.slice(0, 80),
    })),
    // Todos los pending — para comparar con tu vista de DB
    pendingIds: pendingFromAll.map((r) => ({
      id: r.id,
      type: r.type,
      created_at: r.created_at,
      raw_preview: r.raw_message?.slice(0, 60),
    })),
  });
}
