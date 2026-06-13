/**
 * /api/sync/tick — avanza el job de sync UN paso y se re-encadena solo.
 *
 * Protegido con `x-sync-secret`. Responde ACK al instante y hace el trabajo en
 * background (waitUntil), así el self-fetch del paso siguiente no espera los
 * ~segundos del paso actual. Cada invocación es su propia función de Vercel.
 */

import { NextRequest, NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { advanceSyncJob, kickTick } from "@/lib/fitune/sync-job";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  if (req.headers.get("x-sync-secret") !== process.env.SYNC_SECRET) {
    return new NextResponse("unauthorized", { status: 401 });
  }

  let jobId: string | undefined;
  try {
    jobId = (await req.json())?.jobId;
  } catch {
    // sin body válido
  }
  if (!jobId) return new NextResponse("missing jobId", { status: 400 });

  // ACK inmediato; el paso pesado + el encadenado corren en background.
  waitUntil(processAndChain(jobId));
  return NextResponse.json({ accepted: true });
}

async function processAndChain(jobId: string): Promise<void> {
  const { done } = await advanceSyncJob(jobId);
  if (!done) await kickTick(jobId);
}
