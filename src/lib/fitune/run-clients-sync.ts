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
import { sendPushToAdmins, sendPushToFatima } from "@/lib/push";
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
  // Limpiar corridas viejas atascadas en 'running' (función muerta por timeout
  // de Vercel antes de poder cerrarlas). Las marcamos como error para que no
  // queden colgadas y la UI no muestre un estado falso.
  await supabase
    .from("sync_runs")
    .update({
      status: "error",
      detail: "Interrumpido (probable timeout de Vercel).",
      finished_at: new Date().toISOString(),
    })
    .eq("kind", "clients")
    .eq("status", "running");

  const { data: run, error: insErr } = await supabase
    .from("sync_runs")
    .insert({ kind: "clients", trigger, status: "running" })
    .select("id")
    .single();

  if (insErr || !run) {
    console.error("[sync] ⚠️ no se pudo crear sync_runs:", insErr?.message);
  }
  const runId: string | null = run?.id ?? null;
  console.log(`[sync] sync_run creado runId=${runId}`);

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
    // Deadline interno: si el reporte de Metabase tarda demasiado, abortamos
    // ANTES de que Vercel mate la función (60s en Hobby) para poder marcar la
    // corrida como error y no dejarla colgada en 'running'.
    const DEADLINE_MS = 48_000;
    const csv = await Promise.race([
      fetchClientsCsvFromFitune({ range }),
      new Promise<never>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                "Tiempo agotado (~48s): el reporte de Metabase tardó demasiado en " +
                  "cargar dentro de Browserbase. En Vercel Hobby el límite es 60s. " +
                  "Considera Vercel Pro (300s) o reducir el rango."
              )
            ),
          DEADLINE_MS
        )
      ),
    ]);

    console.log("[sync] parseando + upserting...");
    const res = await syncClientsFromCsv(csv);

    console.log(
      `[sync] OK · +${res.inserted} nuevos, ${res.updated} actualizados, ${res.skipped} sin cambio`
    );

    if (runId) {
      const { error: upErr } = await supabase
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
      if (upErr) console.error("[sync] ⚠️ update a 'success' falló:", upErr.message);
      else console.log(`[sync] runId=${runId} marcado success`);
    }

    // Push al terminar la sincronización:
    //  - Con clientes nuevos/actualizados → a TODOS (Fátima + Mel).
    //  - Sin cambios → solo a Mel (admin), para no spamear a Fátima cada noche.
    const huboCambios = res.inserted > 0 || res.updated > 0;
    if (huboCambios) {
      await sendPushToFatima({
        title: "✅ Clientes sincronizados",
        body: `${res.inserted} nuevos · ${res.updated} actualizados desde FitTune`,
      }).catch(() => undefined);
    } else {
      await sendPushToAdmins({
        title: "✅ Clientes sincronizados",
        body: "Sin clientes nuevos — ya estás al día.",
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
    // Quitar caracteres de control (NUL del scrape de Metabase) que Postgres
    // rechaza en columnas text ("unsupported Unicode escape sequence").
    const msg = (err instanceof Error ? err.message : String(err)).replace(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/g,
      ""
    );
    console.error("[sync] ERROR:", msg);

    if (runId) {
      const { error: upErr } = await supabase
        .from("sync_runs")
        .update({
          status: "error",
          detail: msg.slice(0, 2000),
          finished_at: new Date().toISOString(),
        })
        .eq("id", runId);
      if (upErr) console.error("[sync] ⚠️ update a 'error' falló:", upErr.message);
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
