/**
 * /api/sync/scheduled — ARRANCA un sync automático (cron horario vía QStash).
 *
 * A diferencia de /api/sync/cron (red de seguridad que solo destraba jobs
 * atascados), este SÍ inicia una corrida nueva. Lo invoca un schedule de QStash
 * cada hora (ver scripts/setup-sync-schedule.ts). Decisión de Mel 2026-06-16:
 * sync automático cada hora 24/7 en plan Hobby → por eso QStash (los crons de
 * Vercel en Hobby corren solo 1×/día) en vez de vercel.json.
 *
 * No solapa: si ya hay un job 'running' (un sync manual o la corrida horaria
 * anterior aún en curso), NO arranca otro.
 *
 * Auth: secret en header `x-sync-secret` o en el body (QStash publica JSON con
 * { secret }). Mismo criterio que /api/sync/tick.
 */

import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { startSyncJob, kickTick } from "@/lib/fitune/sync-job";
import { secretsMatch } from "@/lib/auth/secrets";
import { IS_DEMO } from "@/lib/demo";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  let bodySecret: string | undefined;
  try {
    const body = await req.json();
    bodySecret = body?.secret;
  } catch {
    // sin body válido (ej. ping manual sin JSON)
  }

  const secret = req.headers.get("x-sync-secret") ?? bodySecret;
  if (!secretsMatch(secret, process.env.SYNC_SECRET)) {
    return new NextResponse("unauthorized", { status: 401 });
  }

  // 200 y no error: QStash reintentaría una corrida que no debe existir.
  if (IS_DEMO) return NextResponse.json({ skipped: "demo" });

  // No solapar corridas: si ya hay un job corriendo, salimos sin arrancar otro.
  const supabase = createServiceClient();
  const { data: running } = await supabase
    .from("sync_jobs")
    .select("id")
    .eq("status", "running")
    .limit(1)
    .maybeSingle();
  if (running) {
    const id = (running as { id: string }).id;
    console.log(`[sync:scheduled] ya hay un job corriendo (${id}); no arranco otro`);
    return NextResponse.json({ skipped: "already-running", jobId: id });
  }

  const jobId = await startSyncJob("scheduled");
  if (!jobId) {
    return new NextResponse("could not start job", { status: 500 });
  }
  console.log(`[sync:scheduled] job creado ${jobId}; disparando 1er tick`);
  await kickTick(jobId);
  return NextResponse.json({ started: true, jobId });
}
