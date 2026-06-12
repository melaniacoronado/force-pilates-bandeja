/**
 * run-clients-sync.ts
 * Orquestador de la sincronización de clientes FitTune → app.
 *
 * Usado por el botón "Sincronizar" en /clientes (server action, trigger='manual').
 * (La corrida nocturna automática se removió — solo sync manual.)
 *
 * Registra cada corrida en `sync_runs` (bitácora) y manda push al terminar
 * (a todos si hubo cambios, solo a admin si no / en error). El push nunca rompe el flujo.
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
  newNames: string[]; // nombres de los registros nuevos (para el resumen en la UI)
  error?: string;
}

export async function runClientsSync(
  trigger: SyncTrigger,
  opts: { notify?: boolean } = {}
): Promise<SyncRunSummary> {
  // `notify=false` lo usa el sync combinado (clientes + membresías) para mandar
  // UNA sola notificación al final en vez de una por cada parte.
  const notify = opts.notify ?? true;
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
    console.error("[sync:clients] ⚠️ no se pudo crear sync_runs:", insErr?.message);
  }
  const runId: string | null = run?.id ?? null;
  console.log(`[sync:clients] sync_run creado runId=${runId}`);

  try {
    // Rango de fecha del reporte: "30 días anteriores" por default. Si Fátima no
    // corre el sync a diario, con "Hoy" se perderían los clientes de los días sin
    // sync; 30 días asegura que siempre aparezcan los recientes. El upsert es
    // no-destructivo, así que re-ver los mismos 30 días no duplica (caen en
    // skipped). Override opcional con FITUNE_SYNC_RANGE.
    // (La carga histórica completa se hizo una vez por CSV import, no por aquí.)
    const range = process.env.FITUNE_SYNC_RANGE ?? "30 días anteriores";

    console.log(`[sync:clients] (${trigger}) descargando CSV de FitTune (rango="${range}")...`);
    // Deadline interno: si el reporte de Metabase tarda demasiado, abortamos
    // ANTES de que Vercel mate la función (60s en Hobby) para poder marcar la
    // corrida como error y no dejarla colgada en 'running'.
    const DEADLINE_MS = 54_000;
    const csv = await Promise.race([
      fetchClientsCsvFromFitune({ range }),
      new Promise<never>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                "Tiempo agotado (~54s): el reporte de Metabase tardó demasiado en " +
                  "cargar dentro de Browserbase. En Vercel Hobby el límite es 60s. " +
                  "Considera Vercel Pro (300s) o reducir el rango."
              )
            ),
          DEADLINE_MS
        )
      ),
    ]);

    console.log("[sync:clients] parseando + upserting...");
    const res = await syncClientsFromCsv(csv);

    console.log(
      `[sync:clients] OK · +${res.inserted} nuevos, ${res.updated} actualizados, ${res.skipped} sin cambio`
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
      if (upErr) console.error("[sync:clients] ⚠️ update a 'success' falló:", upErr.message);
      else console.log(`[sync:clients] runId=${runId} marcado success`);
    }

    // Push al terminar la sincronización:
    //  - Con clientes nuevos/actualizados → a TODOS (Fátima + Mel).
    //  - Sin cambios → solo a Mel (admin), para no spamear a Fátima cada noche.
    const huboCambios = res.inserted > 0 || res.updated > 0;
    if (notify) {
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
    }

    return {
      ok: true,
      runId,
      inserted: res.inserted,
      updated: res.updated,
      skipped: res.skipped,
      seen: res.seen,
      newNames: res.newNames,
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
    console.error("[sync:clients] ERROR:", msg);

    if (runId) {
      const { error: upErr } = await supabase
        .from("sync_runs")
        .update({
          status: "error",
          detail: msg.slice(0, 2000),
          finished_at: new Date().toISOString(),
        })
        .eq("id", runId);
      if (upErr) console.error("[sync:clients] ⚠️ update a 'error' falló:", upErr.message);
    }

    if (notify) {
      await sendPushToAdmins({
        title: isExpired
          ? "Sesión FitTune expirada"
          : "⚠️ Sync de clientes falló",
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
      seen: 0,
      newNames: [],
      error: isExpired
        ? "Sesión de FitTune expirada — regenérala con 'npm run fitune:capture'."
        : msg,
    };
  }
}
