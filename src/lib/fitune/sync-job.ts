/**
 * sync-job.ts
 * Orquestación del sync EN EL SERVIDOR vía un job en BD (tabla `sync_jobs`).
 *
 * Antes el navegador encadenaba los pasos → cerrar/segundo-plano la app cortaba
 * el sync. Ahora:
 *   - El botón crea el job (startSyncJob) y dispara el 1er tick (kickTick).
 *   - `/api/sync/tick` hace UN paso por invocación (advanceSyncJob) y, si falta,
 *     se llama a sí mismo (kickTick) → server-to-server, sin navegador.
 *   - El front lee el row para pintar la barra de progreso.
 *
 * Cada tick es su propia función de Vercel (60s). Un paso (clientes/membresías/
 * reservas) o un lote de créditos (5) caben de sobra.
 */

import { IS_DEMO } from "@/lib/demo";
import { Client as QStashClient } from "@upstash/qstash";
import { createServiceClient } from "@/lib/supabase/server";
import { runClientsSync } from "./run-clients-sync";
import { runMembershipsSync } from "./run-memberships-sync";
import { runReservationsSync } from "./run-reservations-sync";
import { runCreditsSync } from "./run-credits-sync";
import { sendPushToFatima, sendPushToAdmins } from "@/lib/push";

export const SYNC_TICK_PATH = "/api/sync/tick";

/** Resumen por parte que guardamos en sync_jobs.result (para el panel del front). */
export interface JobPart {
  ok: boolean;
  inserted: number;
  updated: number;
  newNames: string[];
  error?: string | null;
}
type JobResult = {
  clientes?: JobPart;
  membresias?: JobPart;
  reservas?: JobPart;
  creditos?: JobPart;
  /** Reintentos del paso ACTUAL (transitorio Steel). Interno; el panel lo ignora. */
  _retries?: number;
};

// Cuántas veces reintentar un paso que falla (ej. 502 de Steel) antes de marcarlo
// fallido y avanzar. QStash reintenta la ENTREGA; esto reintenta el TRABAJO.
const MAX_STEP_RETRIES = 2;

type SummaryLike = {
  ok: boolean;
  inserted?: number;
  updated?: number;
  newNames?: string[];
  error?: string;
};
function toPart(s: SummaryLike | null): JobPart {
  if (!s)
    return { ok: false, inserted: 0, updated: 0, newNames: [], error: "No se pudo correr." };
  return {
    ok: s.ok,
    inserted: s.inserted ?? 0,
    updated: s.updated ?? 0,
    newNames: s.newNames ?? [],
    error: s.error,
  };
}

const MAX_CREDIT_TICKS = 20; // guard anti-bucle (cada tick procesa ≤5)

/** Barra de créditos: 40% → 96% conforme `remaining` baja desde R0 hasta 0. */
function creditsProg(r0: number | null, remaining: number): number {
  if (!r0 || r0 <= 0) return 96;
  return Math.round(40 + 56 * Math.min(1, Math.max(0, (r0 - remaining) / r0)));
}

/** URL base para el self-fetch. Producción debe setear SYNC_BASE_URL. */
function baseUrl(): string | null {
  const explicit = process.env.SYNC_BASE_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return null;
}

/**
 * Dispara (o re-dispara) el siguiente tick.
 *
 * PROD: publica a QStash (cola de Upstash). QStash llama al endpoint desde SUS
 * servidores → es una llamada EXTERNA, así Vercel NO la cuenta como recursión y
 * NO dispara el 508 "Loop Detected" que rompía el self-fetch directo. QStash
 * además reintenta la entrega si falla.
 *
 * LOCAL/sin QStash: cae a fetch directo (en localhost no hay protección de bucle
 * de Vercel, así que sirve para desarrollo).
 */
export async function kickTick(jobId: string): Promise<void> {
  const base = baseUrl();
  const secret = process.env.SYNC_SECRET;
  if (!base || !secret) {
    console.warn(
      `[sync-job] kickTick ABORT: base=${base ? "ok" : "FALTA"} secret=${secret ? "ok" : "FALTA"}`
    );
    return;
  }
  const url = `${base}${SYNC_TICK_PATH}`;
  const qstashToken = process.env.QSTASH_TOKEN;

  if (qstashToken) {
    try {
      // `QSTASH_URL` permite apuntar al endpoint de tu región (la consola de
      // Upstash lo da junto al token). Sin él, el SDK usa el global.
      const qstash = new QStashClient({
        token: qstashToken,
        ...(process.env.QSTASH_URL ? { baseUrl: process.env.QSTASH_URL } : {}),
      });
      // El `secret` viaja en el body; el endpoint lo valida (header o body).
      const res = await qstash.publishJSON({
        url,
        body: { jobId, secret },
        retries: 3,
      });
      console.log(`[sync-job] kickTick QStash encolado job=${jobId} msg=${res.messageId}`);
    } catch (e) {
      console.warn(`[sync-job] kickTick QStash ERROR job=${jobId}:`, String(e));
    }
    return;
  }

  // Fallback directo (local / sin QStash).
  try {
    console.log(`[sync-job] kickTick fetch directo → ${url} job=${jobId}`);
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sync-secret": secret },
      body: JSON.stringify({ jobId }),
      cache: "no-store",
    });
    console.log(`[sync-job] kickTick status=${res.status} job=${jobId}`);
  } catch (e) {
    console.warn(`[sync-job] kickTick ERROR job=${jobId}:`, String(e));
  }
}

/**
 * Crea un job nuevo (o devuelve el que ya esté corriendo, para no duplicar).
 * NO dispara el tick — eso lo hace el caller (startBackgroundSync).
 */

/**
 * Cancela el/los job(s) de sync en curso: marca status='cancelled'.
 *
 * No hace falta "matar" el tick en vuelo: `advanceSyncJob` corta al inicio si el
 * job ya no está 'running', y su update final está guardado con
 * `.eq("status","running")` para que un tick que ya venía corriendo NO reviva el
 * job. Así la cadena de ticks se detiene sola en el siguiente salto.
 *
 * Devuelve cuántos jobs se cancelaron (normalmente 0 o 1).
 */
export async function cancelRunningSyncJobs(): Promise<number> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("sync_jobs")
    .update({
      status: "cancelled",
      phase: "",
      error: "Cancelado manualmente",
      updated_at: new Date().toISOString(),
    })
    .eq("status", "running")
    .select("id");
  return (data ?? []).length;
}

export async function startSyncJob(
  trigger: "manual" | "scheduled"
): Promise<string | null> {
  if (IS_DEMO) return null; // no hay FitTune del cual sincronizar

  const supabase = createServiceClient();
  const { data: existing } = await supabase
    .from("sync_jobs")
    .select("id")
    .eq("status", "running")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing) return (existing as { id: string }).id;

  const { data, error } = await supabase
    .from("sync_jobs")
    .insert({
      status: "running",
      step: "clients",
      progress: 4,
      phase: "Sincronizando clientes…",
      trigger,
    })
    .select("id")
    .single();
  if (error || !data) {
    console.error("[sync-job] no se pudo crear el job:", error?.message);
    return null;
  }
  return (data as { id: string }).id;
}

interface SyncJobRow {
  id: string;
  status: string;
  step: string;
  round_since: string | null;
  credits_r0: number | null;
  credits_ticks: number;
  result: JobResult;
  created_at: string;
  trigger: string | null;
}

// Tope de pared: si un job lleva más de esto corriendo (ej. reintentos que nunca
// avanzan por Steel colgado), lo marcamos error para no encadenar para siempre.
const JOB_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * Avanza el job UN paso. Devuelve {done} para que el tick decida si re-encadena.
 * Cada llamada hace exactamente un paso (o un lote de créditos).
 */
export async function advanceSyncJob(jobId: string): Promise<{ done: boolean }> {
  const supabase = createServiceClient();
  const { data: job } = await supabase
    .from("sync_jobs")
    .select("id, status, step, round_since, credits_r0, credits_ticks, result, created_at, trigger")
    .eq("id", jobId)
    .single();
  const j = job as SyncJobRow | null;
  if (!j || j.status !== "running") return { done: true };

  // Guard de pared: abortar jobs eternos (Steel colgado en cada reintento).
  if (Date.now() - new Date(j.created_at).getTime() > JOB_MAX_AGE_MS) {
    await supabase
      .from("sync_jobs")
      .update({
        status: "error",
        error: "Tiempo máximo del job excedido (15 min).",
        updated_at: new Date().toISOString(),
      })
      .eq("id", jobId);
    return { done: true };
  }

  const result: JobResult = (j.result ?? {}) as JobResult;
  let step = j.step;
  let progress = 0;
  let phase = ""; // cada rama de abajo la setea
  let roundSince = j.round_since;
  let creditsR0 = j.credits_r0;
  let creditsTicks = j.credits_ticks;
  let retries = result._retries ?? 0;

  // ¿Reintentar el paso actual (transitorio) o rendirse y avanzar?
  const canRetry = () => retries < MAX_STEP_RETRIES;

  try {
    if (step === "clients") {
      const c = await runClientsSync("manual", { notify: false });
      if (!c.ok && canRetry()) {
        retries += 1;
        progress = 8;
        phase = `Reintentando clientes… (${retries}/${MAX_STEP_RETRIES})`;
      } else {
        result.clientes = toPart(c);
        retries = 0;
        step = "memberships";
        progress = 22;
        phase = "Sincronizando membresías…";
      }
    } else if (step === "memberships") {
      const m = await runMembershipsSync("manual", { notify: false });
      if (!m.ok && canRetry()) {
        retries += 1;
        progress = 24;
        phase = `Reintentando membresías… (${retries}/${MAX_STEP_RETRIES})`;
      } else {
        result.membresias = toPart(m);
        retries = 0;
        step = "reservations";
        progress = 35;
        phase = "Sincronizando reservas…";
      }
    } else if (step === "reservations") {
      const r = await runReservationsSync("manual", { notify: false });
      if (!r.ok && canRetry()) {
        retries += 1;
        progress = 37;
        phase = `Reintentando reservas… (${retries}/${MAX_STEP_RETRIES})`;
      } else {
        result.reservas = toPart(r);
        retries = 0;
        step = "credits";
        progress = 40;
        roundSince = new Date().toISOString();
        phase = "Actualizando créditos…";
      }
    } else if (step === "credits") {
      const cr = await runCreditsSync("manual", {
        notify: false,
        since: roundSince ?? undefined,
      });
      // Acumular (un lote fallido aporta 0, no rompe el total).
      const prev = result.creditos ?? { ok: true, inserted: 0, updated: 0, newNames: [] };
      result.creditos = {
        ok: prev.ok && cr.ok,
        inserted: 0,
        updated: (prev.updated ?? 0) + (cr.updated ?? 0),
        newNames: [...(prev.newNames ?? []), ...cr.newNames].slice(0, 60),
        error: cr.error ?? prev.error,
      };

      if (!cr.ok && canRetry()) {
        // Lote falló (ej. Steel 502): reintentar el MISMO lote sin avanzar.
        retries += 1;
        progress = creditsR0 != null ? creditsProg(creditsR0, creditsR0) : 40;
        phase = `Reintentando créditos… (${retries}/${MAX_STEP_RETRIES})`;
      } else {
        retries = 0;
        if (cr.ok) {
          if (creditsR0 == null) creditsR0 = cr.remaining; // pendientes tras 1er lote OK
          creditsTicks += 1;
          progress = creditsProg(creditsR0, cr.remaining);
        }
        const keepGoing = cr.ok && cr.remaining > 0 && creditsTicks < MAX_CREDIT_TICKS;
        if (keepGoing) {
          phase = `Actualizando créditos… faltan ${cr.remaining}`;
        } else {
          step = "done";
          progress = 100;
          phase = "";
        }
      }
    } else {
      return { done: true };
    }
    result._retries = retries;
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    console.error("[sync-job] paso falló:", j.step, msg);
    await supabase
      .from("sync_jobs")
      .update({ status: "error", error: msg, updated_at: new Date().toISOString() })
      .eq("id", jobId);
    return { done: true };
  }

  const done = step === "done";
  // Guard anti-resurrección: solo escribimos si el job SIGUE 'running'. Si mientras
  // este tick corría el paso, alguien lo canceló (status='cancelled'), este update
  // no matchea ninguna fila y el job queda cancelado. Sin esto, un tick en vuelo
  // volvería a poner status='running' y reviviría un job ya cancelado.
  const { data: written } = await supabase
    .from("sync_jobs")
    .update({
      step,
      progress,
      phase,
      result,
      round_since: roundSince,
      credits_r0: creditsR0,
      credits_ticks: creditsTicks,
      status: done ? "done" : "running",
      updated_at: new Date().toISOString(),
    })
    .eq("id", jobId)
    .eq("status", "running")
    .select("id");

  // Si no se escribió (job cancelado a mitad), cortamos la cadena.
  if (!written || written.length === 0) return { done: true };

  if (done) {
    await sendJobFinishedPush(result, j.trigger).catch(() => undefined);
  }
  return { done };
}

/**
 * Push de "sincronización terminada".
 *
 * `trigger='scheduled'` (cron horario) = SILENCIOSO salvo que haya algo que
 * reportar: decisión de Mel 2026-06-16 — el sync automático corre cada hora, así
 * que un push de "ya estás al día" cada vez serían ~24 al día. Para automáticos
 * solo notificamos si entraron cambios o si falló todo. El sync MANUAL (botón)
 * sí avisa siempre, para dar feedback de que el botón hizo algo.
 */
async function sendJobFinishedPush(
  result: JobResult,
  trigger: string | null
): Promise<void> {
  const isScheduled = trigger === "scheduled";
  const cChanged = (result.clientes?.inserted ?? 0) + (result.clientes?.updated ?? 0);
  const mChanged = (result.membresias?.inserted ?? 0) + (result.membresias?.updated ?? 0);
  const rChanged = (result.reservas?.inserted ?? 0) + (result.reservas?.updated ?? 0);
  const crChanged = result.creditos?.updated ?? 0;

  const failed: string[] = [];
  if (result.clientes && !result.clientes.ok) failed.push("clientes");
  if (result.membresias && !result.membresias.ok) failed.push("membresías");
  if (result.reservas && !result.reservas.ok) failed.push("reservas");
  if (result.creditos && !result.creditos.ok) failed.push("créditos");

  const partsCount = [result.clientes, result.membresias, result.reservas, result.creditos].filter(
    Boolean
  ).length;

  // Fallo total: siempre alertamos a admins (manual o automático).
  if (partsCount > 0 && failed.length === partsCount) {
    await sendPushToAdmins({
      title: "⚠️ Sync con problemas",
      body: "Falló todo el sync. Revisa la app.",
    });
    return;
  }

  if (cChanged === 0 && mChanged === 0 && rChanged === 0 && crChanged === 0 && failed.length === 0) {
    // Sin cambios y sin fallos: el automático NO molesta; el manual sí confirma.
    if (isScheduled) return;
    await sendPushToFatima({
      title: "✅ Sincronización terminada",
      body: "Sin cambios nuevos — ya estás al día.",
    });
    return;
  }

  const parts: string[] = [];
  if (cChanged) parts.push(`${result.clientes?.inserted ?? 0} clientes`);
  if (mChanged) parts.push(`${result.membresias?.inserted ?? 0} membresías`);
  if (rChanged) parts.push(`${result.reservas?.inserted ?? 0} reservas`);
  if (crChanged) parts.push(`${crChanged} créditos`);
  let body = parts.length ? `Cambios: ${parts.join(" · ")}` : "Datos actualizados";
  if (failed.length) body += ` · ojo: falló ${failed.join(" y ")}`;

  await sendPushToFatima({ title: "✅ Sincronizado desde FitTune", body });
}
