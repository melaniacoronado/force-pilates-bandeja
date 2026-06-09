/**
 * run-clients-sync.ts
 * Orquestador de la sincronización de clientes FitTune → app.
 *
 * Usado por:
 *   - El botón "Sincronizar" en /clientes (server action, trigger='manual').
 *   - El cron nocturno de Vercel (/api/cron/sync-clients, trigger='scheduled').
 *
 * Registra cada corrida en `sync_runs` (bitácora) y manda push a Mel (admin) al
 * terminar — éxito o fallo. El push nunca rompe el flujo.
 */

import { createServiceClient } from "@/lib/supabase/server";
import { sendPushToAdmins } from "@/lib/push";
import { fetchClientsCsvFromFitune } from "./export-clients";
import { syncClientsFromCsv } from "./sync-clients";
import { FituneSessionExpiredError } from "./browser";

export type SyncTrigger = "manual" | "scheduled";

export interface SyncRunSummary {
  ok: boolean;
  runId: string | null;
  inserted: number;
  updated: number;
  skipped: number;
  seen: number;
  error?: string;
}

export async function runClientsSync(
  trigger: SyncTrigger
): Promise<SyncRunSummary> {
  const supabase = createServiceClient();

  // Abrir la bitácora.
  const { data: run, error: insErr } = await supabase
    .from("sync_runs")
    .insert({ kind: "clients", trigger, status: "running" })
    .select("id")
    .single();

  if (insErr || !run) {
    console.error("[sync] no se pudo crear sync_runs:", insErr?.message);
  }
  const runId: string | null = run?.id ?? null;

  try {
    // Rango de fecha del reporte según el trigger:
    //  - manual: "Hoy" (Mel sincroniza justo después de dar de alta a alguien).
    //  - nocturno: "Ayer" — el cron corre de madrugada (3am MX), así que "Ayer"
    //    captura el día completo recién cerrado. El upsert es idempotente, así
    //    que no importa si algo se traslapa con el botón manual.
    // Override opcional con env FITUNE_SYNC_RANGE.
    const range =
      process.env.FITUNE_SYNC_RANGE ??
      (trigger === "manual" ? "Hoy" : "Ayer");

    console.log(`[sync] (${trigger}) descargando CSV de FitTune (rango="${range}")...`);
    const csv = await fetchClientsCsvFromFitune({ range });

    console.log("[sync] parseando + upserting...");
    const res = await syncClientsFromCsv(csv);

    console.log(
      `[sync] OK · +${res.inserted} nuevos, ${res.updated} actualizados, ${res.skipped} sin cambio`
    );

    if (runId) {
      await supabase
        .from("sync_runs")
        .update({
          status: "success",
          rows_seen: res.seen,
          rows_inserted: res.inserted,
          rows_updated: res.updated,
          rows_skipped: res.skipped,
          detail: res.detail,
          finished_at: new Date().toISOString(),
        })
        .eq("id", runId);
    }

    // Push a Mel solo si hubo cambios (evita spam nocturno cuando no hay nada).
    if (res.inserted > 0 || res.updated > 0) {
      await sendPushToAdmins({
        title: "✅ Clientes sincronizados",
        body: `+${res.inserted} nuevos · ${res.updated} actualizados (FitTune → app)`,
      }).catch(() => undefined);
    }

    return {
      ok: true,
      runId,
      inserted: res.inserted,
      updated: res.updated,
      skipped: res.skipped,
      seen: res.seen,
    };
  } catch (err) {
    const isExpired = err instanceof FituneSessionExpiredError;
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[sync] ERROR:", msg);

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

    await sendPushToAdmins({
      title: isExpired
        ? "Sesión FitTune expirada"
        : "⚠️ Sync de clientes falló",
      body: isExpired
        ? "Corre 'npm run fitune:capture' para regenerar la sesión."
        : msg.slice(0, 140),
    }).catch(() => undefined);

    return {
      ok: false,
      runId,
      inserted: 0,
      updated: 0,
      skipped: 0,
      seen: 0,
      error: isExpired
        ? "Sesión de FitTune expirada — regenérala con 'npm run fitune:capture'."
        : msg,
    };
  }
}
