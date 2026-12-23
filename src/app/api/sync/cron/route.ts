/**
 * /api/sync/cron — RED DE SEGURIDAD (no inicia syncs nuevos).
 *
 * Mel eligió "solo al picar el botón", así que este cron NO arranca corridas:
 * solo RE-ENCADENA jobs que quedaron atascados en 'running' (ej. si un tick
 * murió a mitad del chain). Corre 1×/día (vercel.json) — suficiente para
 * destrabar; los jobs atascados son raros.
 *
 * Vercel manda `Authorization: Bearer ${CRON_SECRET}` en los crons. También
 * aceptamos `x-sync-secret` para poder dispararlo a mano.
 */

import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { kickTick } from "@/lib/fitune/sync-job";
import { secretsMatch } from "@/lib/auth/secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const STUCK_MS = 3 * 60 * 1000; // 'running' sin avanzar > 3 min = atascado

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const bearer = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
  const okCron = secretsMatch(bearer, process.env.CRON_SECRET);
  const okManual = secretsMatch(
    req.headers.get("x-sync-secret"),
    process.env.SYNC_SECRET
  );
  if (!okCron && !okManual) {
    return new NextResponse("unauthorized", { status: 401 });
  }

  const supabase = createServiceClient();
  const cutoff = new Date(Date.now() - STUCK_MS).toISOString();
  const { data } = await supabase
    .from("sync_jobs")
    .select("id")
    .eq("status", "running")
    .lt("updated_at", cutoff);

  const ids = (data ?? []).map((j) => (j as { id: string }).id);
  for (const id of ids) {
    await kickTick(id);
  }
  return NextResponse.json({ resumed: ids.length });
}
