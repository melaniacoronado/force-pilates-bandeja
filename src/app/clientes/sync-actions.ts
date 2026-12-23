"use server";

/**
 * Server Actions para el botón "Sincronizar" (usado en /clientes y /agenda).
 *
 * IMPORTANTE — por qué pasos SEPARADOS (no una sola acción combinada):
 *   Cada sync (clientes/membresías/reservas) abre su propia sesión de Browserbase
 *   y puede tardar decenas de segundos. En Vercel Hobby el límite por invocación
 *   es 60s. Si corriéramos los tres en la MISMA invocación, el último se queda sin
 *   presupuesto y Vercel mata la función. Solución: el botón los dispara como
 *   requests SEPARADOS → cada uno corre en su propia función con sus 60s.
 *
 *   Orden: clientes → membresías → reservas → créditos. El match de
 *   membresías/reservas usa nombre/correo (conviene que el cliente ya exista),
 *   y el de créditos necesita las membresías activas ya cargadas.
 *
 * Notificación: para mandar UNA sola push (no una por parte), los cuatro pasos
 * corren con notify=false y el ÚLTIMO (créditos) manda la push combinada.
 */

import { revalidatePath } from "next/cache";
import { runClientsSync, type SyncRunSummary } from "@/lib/fitune/run-clients-sync";
import {
  runMembershipsSync,
  type MembershipsSyncRunSummary,
} from "@/lib/fitune/run-memberships-sync";
import {
  runReservationsSync,
  type ReservationsSyncRunSummary,
} from "@/lib/fitune/run-reservations-sync";
import {
  runCreditsSync,
  type CreditsSyncRunSummary,
} from "@/lib/fitune/run-credits-sync";
import { sendPushToAdmins, sendPushToFatima } from "@/lib/push";
import { startSyncJob, kickTick, cancelRunningSyncJobs } from "@/lib/fitune/sync-job";
import { requireUserInAction } from "@/lib/auth/session";

/**
 * Arranca el sync EN SEGUNDO PLANO (servidor). Crea el job y dispara el 1er
 * tick; el resto se auto-encadena server-to-server (ver sync-job.ts). El botón
 * solo necesita el jobId para luego sondear el progreso. Fátima puede cerrar la
 * app: el sync sigue.
 */
export async function startBackgroundSync(): Promise<{ jobId: string | null }> {
  await requireUserInAction();
  const jobId = await startSyncJob("manual");
  if (jobId) {
    // Await del ACK (el endpoint responde al instante vía waitUntil).
    await kickTick(jobId);
  }
  return { jobId };
}

/**
 * Cancela el sync en curso (lo marca 'cancelled' en el servidor). El botón
 * "Cancelar" la llama; el resto lo detecta al sondear el row. Devuelve cuántos
 * jobs se cancelaron (0 si ya no había ninguno corriendo).
 */
export async function cancelBackgroundSync(): Promise<{ cancelled: number }> {
  await requireUserInAction();
  const cancelled = await cancelRunningSyncJobs();
  return { cancelled };
}

/** Paso 1: solo clientes. notify=false (la push combinada va en el paso 3). */
export async function syncClientsStep(): Promise<SyncRunSummary> {
  await requireUserInAction();
  const summary = await runClientsSync("manual", { notify: false });
  if (summary.ok) {
    revalidatePath("/clientes");
    revalidatePath("/agenda");
  }
  return summary;
}

/** Paso 2: solo membresías. notify=false. */
export async function syncMembershipsStep(): Promise<MembershipsSyncRunSummary> {
  await requireUserInAction();
  const summary = await runMembershipsSync("manual", { notify: false });
  if (summary.ok) revalidatePath("/clientes");
  return summary;
}

/**
 * Paso 3: solo reservas. notify=false (la push combinada va en el paso 4).
 */
export async function syncReservationsStep(): Promise<ReservationsSyncRunSummary> {
  await requireUserInAction();
  const reservations = await runReservationsSync("manual", { notify: false });
  if (reservations.ok) revalidatePath("/agenda");
  return reservations;
}

/**
 * Paso 4: créditos restantes (reconcilia sesiones_usadas contra FitTune). Recibe
 * los resúmenes de los pasos previos para mandar UNA push combinada al final.
 * Cualquiera puede ser null si su paso falló del lado del cliente (red, etc.).
 */
export async function syncCreditsStep(
  clients: SyncRunSummary | null,
  memberships: MembershipsSyncRunSummary | null,
  reservations: ReservationsSyncRunSummary | null
): Promise<CreditsSyncRunSummary> {
  await requireUserInAction();
  // `since` se genera en el SERVIDOR (no en el navegador) para que coincida con
  // el reloj de `credits_synced_at` — evita que un desfase de relojes deje el
  // auto-encadenado en bucle. Se devuelve para que las continuaciones lo reusen.
  // NO mandamos el push aquí: el botón lo dispara con notifySyncFinished cuando
  // el bucle de continuaciones de créditos terminó de verdad (remaining=0), para
  // que el aviso "Sincronización terminada" llegue al final-final, no a medias.
  const since = new Date().toISOString();
  const credits = await runCreditsSync("manual", { notify: false, since });
  if (credits.ok) revalidatePath("/clientes");
  return { ...credits, roundSince: since };
}

/**
 * Push combinado de "sincronización terminada". El botón la llama UNA vez, al
 * cerrar el bucle de créditos, con los resúmenes ya agregados (créditos = suma
 * de todas las continuaciones). Va a todos (Fátima + admin), con o sin cambios.
 */
export async function notifySyncFinished(
  clients: SyncRunSummary | null,
  memberships: MembershipsSyncRunSummary | null,
  reservations: ReservationsSyncRunSummary | null,
  credits: CreditsSyncRunSummary | null
): Promise<void> {
  await requireUserInAction();
  await sendCombinedPush(clients, memberships, reservations, credits).catch(
    () => undefined
  );
}

/**
 * Continuación del sync de créditos: el botón la re-dispara en bucle (cada una
 * es su propia invocación de Vercel, 60s) hasta que ya pasó por todos los de
 * ESTA ronda (remaining=0). `since` = inicio de la ronda (mismo para todas las
 * llamadas del mismo pico). Sin push (la combinada ya se mandó en el paso 4).
 */
export async function syncCreditsContinue(
  since: string
): Promise<CreditsSyncRunSummary> {
  await requireUserInAction();
  const credits = await runCreditsSync("manual", { notify: false, since });
  if (credits.ok) revalidatePath("/clientes");
  return credits;
}

async function sendCombinedPush(
  c: SyncRunSummary | null,
  m: MembershipsSyncRunSummary | null,
  r: ReservationsSyncRunSummary | null,
  cr: CreditsSyncRunSummary | null
): Promise<void> {
  const cChanged = c ? (c.inserted || 0) + (c.updated || 0) : 0;
  const mChanged = m ? (m.inserted || 0) + (m.updated || 0) : 0;
  const rChanged = r ? (r.inserted || 0) + (r.updated || 0) : 0;
  const crChanged = cr ? cr.updated || 0 : 0;

  const failed: string[] = [];
  if (!c || !c.ok) failed.push("clientes");
  if (!m || !m.ok) failed.push("membresías");
  if (!r || !r.ok) failed.push("reservas");
  if (!cr || !cr.ok) failed.push("créditos");

  if (failed.length === 4) {
    await sendPushToAdmins({
      title: "⚠️ Sync con problemas",
      body: "Falló todo el sync. Revisa la app.",
    });
    return;
  }

  if (
    cChanged === 0 &&
    mChanged === 0 &&
    rChanged === 0 &&
    crChanged === 0 &&
    failed.length === 0
  ) {
    // Antes esto iba solo a admin. Ahora va a TODOS para avisar que la sync
    // terminó aunque no haya cambios nuevos.
    await sendPushToFatima({
      title: "✅ Sincronización terminada",
      body: "Sin cambios nuevos — ya estás al día.",
    });
    return;
  }

  const parts: string[] = [];
  if (cChanged) parts.push(`${c!.inserted} clientes`);
  if (mChanged) parts.push(`${m!.inserted} membresías`);
  if (rChanged) parts.push(`${r!.inserted} reservas`);
  if (crChanged) parts.push(`${crChanged} créditos`);
  let body = parts.length ? `Cambios: ${parts.join(" · ")}` : "Datos actualizados";
  if (failed.length) body += ` · ojo: falló ${failed.join(" y ")}`;

  await sendPushToFatima({
    title: "✅ Sincronizado desde FitTune",
    body,
  });
}

/** Solo clientes con su propia push — se mantiene por compatibilidad. */
export async function syncClientsNow(): Promise<SyncRunSummary> {
  await requireUserInAction();
  const summary = await runClientsSync("manual");
  if (summary.ok) revalidatePath("/clientes");
  return summary;
}
