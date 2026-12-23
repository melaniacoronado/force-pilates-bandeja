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
import { secretsMatch } from "@/lib/auth/secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  let jobId: string | undefined;
  let bodySecret: string | undefined;
  try {
    const body = await req.json();
    jobId = body?.jobId;
    bodySecret = body?.secret;
  } catch {
    // sin body válido
  }

  // El secreto puede venir en el header (fetch directo) o en el body (QStash).
  const secret = req.headers.get("x-sync-secret") ?? bodySecret;
  // Antes era `secret !== process.env.SYNC_SECRET`: con la variable ausente la
  // comparación quedaba `undefined !== undefined` → false y el endpoint se
  // abría solo. secretsMatch falla cerrado y compara en tiempo constante.
  if (!secretsMatch(secret, process.env.SYNC_SECRET)) {
    return new NextResponse("unauthorized", { status: 401 });
  }
  if (!jobId) return new NextResponse("missing jobId", { status: 400 });

  // ACK inmediato; el paso pesado + el encadenado corren en background.
  waitUntil(processAndChain(jobId));
  return NextResponse.json({ accepted: true });
}

// Presupuesto por tick: si el paso (sobre todo el connect de Steel/Cloudflare en
// créditos) se cuelga y se acerca a los 60s de Vercel, NO esperamos a que lo
// maten — cortamos a los 52s y encadenamos igual. El siguiente tick reintenta
// saltándose lo ya hecho (filtro `since`). Así la cadena se auto-sana aunque un
// tick se cuelgue, sin depender de la app abierta ni del cron.
const TICK_BUDGET_MS = 52_000;

async function processAndChain(jobId: string): Promise<void> {
  const t0 = Date.now();
  console.log(`[tick] start job=${jobId}`);
  let timedOut = false;
  const result = await Promise.race([
    advanceSyncJob(jobId),
    new Promise<{ done: boolean }>((resolve) =>
      setTimeout(() => {
        timedOut = true;
        resolve({ done: false });
      }, TICK_BUDGET_MS)
    ),
  ]);
  const ms = Date.now() - t0;
  console.log(
    `[tick] step end job=${jobId} done=${result.done} timedOut=${timedOut} ms=${ms} → chain=${!result.done}`
  );
  if (!result.done) await kickTick(jobId);
}
