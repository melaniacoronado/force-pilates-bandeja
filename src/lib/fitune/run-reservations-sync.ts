/**
 * run-reservations-sync.ts
 * Orquestador de la sincronización de reservas FitTune → app (3ª dirección).
 *
 * Corre DESPUÉS del sync de clientes (mismo botón en /clientes / /agenda), porque
 * el match de reservas a cliente es por correo→nombre y le ayuda que el cliente
 * ya exista localmente. Igual la reserva se guarda aunque no matchee (client_id null).
 *
 * Registra la corrida en `sync_runs` (kind='reservations') y manda push al
 * terminar. El push nunca rompe el flujo.
 */

import { createServiceClient } from "@/lib/supabase/server";
import { sendPushToAdmins, sendPushToFatima } from "@/lib/push";
import { fetchReservationsCsvFromFitune } from "./export-reservations";
import { syncReservationsFromCsv } from "./sync-reservations";
import { FituneSessionExpiredError } from "./browser";
import type { SyncTrigger } from "./run-clients-sync";

export interface ReservationsSyncRunSummary {
  ok: boolean;
  runId: string | null;
  inserted: number;
  updated: number;
  skipped: number;
  active: number;
  seen: number;
  newNames: string[]; // "Cliente — Clase · fecha hora" de las nuevas (resumen UI)
  error?: string;
}

export async function runReservationsSync(
  trigger: SyncTrigger,
  opts: { notify?: boolean } = {}
): Promise<ReservationsSyncRunSummary> {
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
    .eq("kind", "reservations")
    .eq("status", "running");

  const { data: run, error: insErr } = await supabase
    .from("sync_runs")
    .insert({ kind: "reservations", trigger, status: "running" })
    .select("id")
    .single();

  if (insErr || !run) {
    console.error("[sync:reservations] ⚠️ no se pudo crear sync_runs:", insErr?.message);
  }
  const runId: string | null = run?.id ?? null;
  console.log(`[sync:reservations] sync_run creado runId=${runId}`);

  try {
    console.log(`[sync:reservations] (${trigger}) descargando CSV de reservas...`);
    // Deadline interno para abortar antes de que Vercel mate la función (60s Hobby).
    const DEADLINE_MS = 45_000;
    const csv = await Promise.race([
      fetchReservationsCsvFromFitune(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                "Tiempo agotado (~45s) bajando el CSV de reservas dentro de " +
                  "Browserbase. El date-picker custom puede estar tardando; revisar logs."
              )
            ),
          DEADLINE_MS
        )
      ),
    ]);

    console.log("[sync:reservations] parseando + upserting...");
    const res = await syncReservationsFromCsv(csv);
    console.log(
      `[sync:reservations] OK · activas=${res.active} · +${res.inserted} nuevas, ${res.updated} actualizadas, ${res.skipped} omitidas`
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
      if (upErr) console.error("[sync:reservations] ⚠️ update a 'success' falló:", upErr.message);
    }

    const huboCambios = res.inserted > 0 || res.updated > 0;
    if (notify) {
      if (huboCambios) {
        await sendPushToFatima({
          title: "✅ Reservas sincronizadas",
          body: `${res.inserted} nuevas · ${res.updated} actualizadas desde FitTune`,
        }).catch(() => undefined);
      } else {
        await sendPushToAdmins({
          title: "✅ Reservas sincronizadas",
          body: "Sin reservas nuevas — ya estás al día.",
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
    console.error("[sync:reservations] ERROR:", msg);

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
        title: isExpired ? "Sesión FitTune expirada" : "⚠️ Sync de reservas falló",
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
