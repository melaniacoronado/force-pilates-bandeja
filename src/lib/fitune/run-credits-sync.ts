/**
 * run-credits-sync.ts
 * Orquestador de la sincronización de CRÉDITOS RESTANTES FitTune → app.
 *
 * Corre como 4º (y último) paso del botón "Sincronizar", DESPUÉS de membresías
 * (necesita que las membresías activas ya existan localmente para saber a qué
 * clientes consultar).
 *
 * Registra la corrida en `sync_runs` (kind='credits'). La push combinada de todo
 * el botón se manda desde acá (ver sync-actions.ts).
 */

import { createServiceClient } from "@/lib/supabase/server";
import { sendPushToAdmins } from "@/lib/push";
import { syncCreditsFromFitune } from "./sync-credits";
import { FituneSessionExpiredError } from "./browser";
import type { SyncTrigger } from "./run-clients-sync";

export interface CreditsSyncRunSummary {
  ok: boolean;
  runId: string | null;
  inserted: number; // siempre 0 (créditos no inserta); presente por uniformidad
  updated: number; // membresías cuyo sesiones_usadas cambió
  skipped: number;
  visited: number;
  remaining: number; // membresías que rotan a la próxima corrida
  seen: number;
  newNames: string[]; // "Cliente — Paquete (Y→Z restantes)" de las que cambiaron
  roundSince?: string; // marca de ronda (server time) para el auto-encadenado
  error?: string;
}

export async function runCreditsSync(
  trigger: SyncTrigger,
  opts: { notify?: boolean; since?: string } = {}
): Promise<CreditsSyncRunSummary> {
  const notify = opts.notify ?? true;
  const supabase = createServiceClient();

  // Limpiar corridas viejas atascadas en 'running' (función muerta por timeout).
  await supabase
    .from("sync_runs")
    .update({
      status: "error",
      detail: "Interrumpido (probable timeout de Vercel).",
      finished_at: new Date().toISOString(),
    })
    .eq("kind", "credits")
    .eq("status", "running");

  const { data: run, error: insErr } = await supabase
    .from("sync_runs")
    .insert({ kind: "credits", trigger, status: "running" })
    .select("id")
    .single();

  if (insErr || !run) {
    console.error("[sync:credits] ⚠️ no se pudo crear sync_runs:", insErr?.message);
  }
  const runId: string | null = run?.id ?? null;
  console.log(`[sync:credits] sync_run creado runId=${runId}`);

  try {
    console.log(`[sync:credits] (${trigger}) consultando créditos en FitTune...`);
    const res = await syncCreditsFromFitune({ since: opts.since });
    console.log(
      `[sync:credits] OK · visitados=${res.visited} · ${res.updated} actualizadas, ` +
        `${res.unchanged} al día, ${res.skipped} omitidas, ${res.remaining} pendientes`
    );

    if (runId) {
      const { error: upErr } = await supabase
        .from("sync_runs")
        .update({
          status: "success",
          rows_seen: res.seen,
          rows_inserted: 0,
          rows_updated: res.updated,
          rows_skipped: res.skipped,
          detail: res.detail,
          finished_at: new Date().toISOString(),
        })
        .eq("id", runId);
      if (upErr) console.error("[sync:credits] ⚠️ update a 'success' falló:", upErr.message);
    }

    if (notify) {
      await sendPushToAdmins({
        title: "✅ Créditos sincronizados",
        body:
          res.updated > 0
            ? `${res.updated} membresías ajustadas desde FitTune`
            : "Créditos al día — sin ajustes.",
      }).catch(() => undefined);
    }

    return {
      ok: true,
      runId,
      inserted: 0,
      updated: res.updated,
      skipped: res.skipped,
      visited: res.visited,
      remaining: res.remaining,
      seen: res.seen,
      newNames: res.changedNames,
    };
  } catch (err) {
    const isExpired = err instanceof FituneSessionExpiredError;
    const msg = (err instanceof Error ? err.message : String(err)).replace(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/g,
      ""
    );
    console.error("[sync:credits] ERROR:", msg);

    if (runId) {
      await supabase
        .from("sync_runs")
        .update({
          status: "error",
          detail: msg.slice(0, 2000),
          finished_at: new Date().toISOString(),
        })
        .eq("id", runId);
    }

    if (notify) {
      await sendPushToAdmins({
        title: isExpired ? "Sesión FitTune expirada" : "⚠️ Sync de créditos falló",
        body: isExpired
          ? "Corre 'npm run fitune:capture' para regenerar la sesión."
          : msg.slice(0, 140),
      }).catch(() => undefined);
    }

    return {
      ok: false,
      runId,
      inserted: 0,
      updated: 0,
      skipped: 0,
      visited: 0,
      remaining: 0,
      seen: 0,
      newNames: [],
      error: isExpired
        ? "Sesión de FitTune expirada — regenérala con 'npm run fitune:capture'."
        : msg,
    };
  }
}
