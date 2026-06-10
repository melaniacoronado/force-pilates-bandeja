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
 *   Orden: clientes → membresías → reservas. El match de membresías/reservas usa
 *   nombre/correo, así que conviene que el cliente ya exista localmente primero.
 *
 * Notificación: para mandar UNA sola push (no una por parte), los tres pasos
 * corren con notify=false y el ÚLTIMO (reservas) manda la push combinada.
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
import { sendPushToAdmins, sendPushToFatima } from "@/lib/push";

/** Paso 1: solo clientes. notify=false (la push combinada va en el paso 3). */
export async function syncClientsStep(): Promise<SyncRunSummary> {
  const summary = await runClientsSync("manual", { notify: false });
  if (summary.ok) {
    revalidatePath("/clientes");
    revalidatePath("/agenda");
  }
  return summary;
}

/** Paso 2: solo membresías. notify=false. */
export async function syncMembershipsStep(): Promise<MembershipsSyncRunSummary> {
  const summary = await runMembershipsSync("manual", { notify: false });
  if (summary.ok) revalidatePath("/clientes");
  return summary;
}

/**
 * Paso 3: solo reservas. Recibe los resúmenes de los pasos previos para mandar
 * UNA push combinada al final. Cualquiera puede ser null si su paso falló del
 * lado del cliente (timeout de red, etc.).
 */
export async function syncReservationsStep(
  clients: SyncRunSummary | null,
  memberships: MembershipsSyncRunSummary | null
): Promise<ReservationsSyncRunSummary> {
  const reservations = await runReservationsSync("manual", { notify: false });
  if (reservations.ok) revalidatePath("/agenda");
  await sendCombinedPush(clients, memberships, reservations).catch(() => undefined);
  return reservations;
}

async function sendCombinedPush(
  c: SyncRunSummary | null,
  m: MembershipsSyncRunSummary | null,
  r: ReservationsSyncRunSummary | null
): Promise<void> {
  const cChanged = c ? (c.inserted || 0) + (c.updated || 0) : 0;
  const mChanged = m ? (m.inserted || 0) + (m.updated || 0) : 0;
  const rChanged = r ? (r.inserted || 0) + (r.updated || 0) : 0;

  const failed: string[] = [];
  if (!c || !c.ok) failed.push("clientes");
  if (!m || !m.ok) failed.push("membresías");
  if (!r || !r.ok) failed.push("reservas");

  if (failed.length === 3) {
    await sendPushToAdmins({
      title: "⚠️ Sync con problemas",
      body: "Falló: clientes, membresías y reservas. Revisa la app.",
    });
    return;
  }

  if (cChanged === 0 && mChanged === 0 && rChanged === 0 && failed.length === 0) {
    await sendPushToAdmins({
      title: "✅ Sincronizado",
      body: "Sin cambios nuevos — ya estás al día.",
    });
    return;
  }

  const parts: string[] = [];
  if (cChanged) parts.push(`${c!.inserted} clientes`);
  if (mChanged) parts.push(`${m!.inserted} membresías`);
  if (rChanged) parts.push(`${r!.inserted} reservas`);
  let body = parts.length ? `Nuevas: ${parts.join(" · ")}` : "Datos actualizados";
  if (failed.length) body += ` · ojo: falló ${failed.join(" y ")}`;

  await sendPushToFatima({
    title: "✅ Sincronizado desde FitTune",
    body,
  });
}

/** Solo clientes con su propia push — se mantiene por compatibilidad. */
export async function syncClientsNow(): Promise<SyncRunSummary> {
  const summary = await runClientsSync("manual");
  if (summary.ok) revalidatePath("/clientes");
  return summary;
}
