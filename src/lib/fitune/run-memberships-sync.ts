/**
 * run-memberships-sync.ts
 * Orquestador de la sincronización de membresías FitTune → app.
 *
 * Corre DESPUÉS del sync de clientes (mismo botón en /clientes), porque el match
 * de membresías es por nombre y necesita que el cliente ya exista localmente.
 *
 * Registra la corrida en `sync_runs` (kind='memberships') y manda push al
 * terminar (a todos si hubo cambios, solo a admin si no / en error).
 */

import { createServiceClient } from "@/lib/supabase/server";
import { sendPushToAdmins, sendPushToFatima } from "@/lib/push";
import { fetchMembershipsCsvFromFitune } from "./export-memberships";
import { syncMembershipsFromCsv } from "./sync-memberships";
import { FituneSessionExpiredError } from "./browser";
import type { SyncTrigger } from "./run-clients-sync";

export interface MembershipsSyncRunSummary {
  ok: boolean;
  runId: string | null;
  inserted: number;
  updated: number;
  skipped: number;
  active: number;
  seen: number;
  newNames: string[]; // "Cliente — Paquete" de las nuevas (resumen UI)
  error?: string;
}

export async function runMembershipsSync(
  trigger: SyncTrigger,
  opts: { notify?: boolean } = {}
): Promise<MembershipsSyncRunSummary> {
  // `notify=false` lo usa el sync combinado para mandar UNA sola notificación.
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
    .eq("kind", "memberships")
    .eq("status", "running");

  const { data: run, error: insErr } = await supabase
    .from("sync_runs")
    .insert({ kind: "memberships", trigger, status: "running" })
    .select("id")
    .single();

  if (insErr || !run) {
    console.error("[sync:memberships] ⚠️ no se pudo crear sync_runs:", insErr?.message);
  }
  const runId: string | null = run?.id ?? null;
  console.log(`[sync:memberships] sync_run creado runId=${runId}`);

  try {
    console.log(`[sync:memberships] (${trigger}) descargando CSV de membresías...`);
    // Deadline interno para abortar antes de que Vercel mate la función.
    const DEADLINE_MS = 40_000;
    const csv = await Promise.race([
      fetchMembershipsCsvFromFitune(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                "Tiempo agotado (~40s) bajando el CSV de membresías dentro de " +
                  "Browserbase. Si pasa seguido, considerar correr el sync de " +
                  "membresías en su propio botón (sesión Browserbase aparte)."
              )
            ),
          DEADLINE_MS
        )
      ),
    ]);

    console.log("[sync:memberships] parseando + upserting...");
    const res = await syncMembershipsFromCsv(csv);
    console.log(
      `[sync:memberships] OK · activas=${res.active} · +${res.inserted} nuevas, ${res.updated} actualizadas, ${res.skipped} omitidas`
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
      if (upErr) console.error("[sync:memberships] ⚠️ update a 'success' falló:", upErr.message);
    }

    const huboCambios = res.inserted > 0 || res.updated > 0;
    if (notify) {
      if (huboCambios) {
        await sendPushToFatima({
          title: "✅ Membresías sincronizadas",
          body: `${res.inserted} nuevas · ${res.updated} actualizadas desde FitTune`,
        }).catch(() => undefined);
      } else {
        await sendPushToAdmins({
          title: "✅ Membresías sincronizadas",
          body: "Sin membresías nuevas — ya estás al día.",
        }).catch(() => undefined);
      }
    }

    return {
      ok: true,
      runId,
      inserted: res.inserted,
      updated: res.updated,
      skipped: res.skipped,
      active: res.active,
      seen: res.seen,
      newNames: res.newNames,
    };
  } catch (err) {
    const isExpired = err instanceof FituneSessionExpiredError;
    const msg = (err instanceof Error ? err.message : String(err)).replace(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/g,
      ""
    );
    console.error("[sync:memberships] ERROR:", msg);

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
        title: isExpired ? "Sesión FitTune expirada" : "⚠️ Sync de membresías falló",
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
      active: 0,
      seen: 0,
      newNames: [],
      error: isExpired
        ? "Sesión de FitTune expirada — regenérala con 'npm run fitune:capture'."
        : msg,
    };
  }
}
