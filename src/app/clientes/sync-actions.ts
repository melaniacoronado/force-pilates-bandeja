"use server";

/**
 * Server Actions para el botón "Sincronizar" de /clientes.
 *
 * IMPORTANTE — por qué DOS acciones separadas (no una combinada):
 *   El sync de clientes (reporte Metabase) puede tardar ~50s solo. En Vercel
 *   Hobby el límite por invocación es 60s. Si corriéramos clientes + membresías
 *   en la MISMA invocación, membresías se queda sin presupuesto y Vercel mata la
 *   función a los 60s (pasó el 2026-06-09). Solución: el botón las dispara como
 *   DOS requests separados → cada una corre en su propia función con sus 60s.
 *
 *   El match de membresías es por NOMBRE, así que el botón corre clientes PRIMERO
 *   y membresías DESPUÉS (cuando el cliente ya existe localmente).
 *
 * Notificación: para mandar UNA sola push (no una por parte), la acción de
 * clientes corre con notify=false y la de membresías recibe el resumen de
 * clientes y manda la push combinada al final.
 */

import { revalidatePath } from "next/cache";
import { runClientsSync, type SyncRunSummary } from "@/lib/fitune/run-clients-sync";
import {
  runMembershipsSync,
  type MembershipsSyncRunSummary,
} from "@/lib/fitune/run-memberships-sync";
import { sendPushToAdmins, sendPushToFatima } from "@/lib/push";

/** Paso 1: solo clientes. notify=false (la push combinada va en el paso 2). */
export async function syncClientsStep(): Promise<SyncRunSummary> {
  const summary = await runClientsSync("manual", { notify: false });
  if (summary.ok) revalidatePath("/clientes");
  return summary;
}

/**
 * Paso 2: solo membresías. Recibe el resumen del paso 1 (clientes) para mandar
 * UNA push combinada al final. `clients=null` si el paso 1 falló del lado del
 * cliente (timeout de red, etc.).
 */
export async function syncMembershipsStep(
  clients: SyncRunSummary | null
): Promise<MembershipsSyncRunSummary> {
  const memberships = await runMembershipsSync("manual", { notify: false });
  if (memberships.ok) revalidatePath("/clientes");
  await sendCombinedPush(clients, memberships).catch(() => undefined);
  return memberships;
}

async function sendCombinedPush(
  c: SyncRunSummary | null,
  m: MembershipsSyncRunSummary
): Promise<void> {
  const cChanged = c ? (c.inserted || 0) + (c.updated || 0) : 0;
  const mChanged = (m.inserted || 0) + (m.updated || 0);
  const clientsFailed = !c || !c.ok;
  const algunaFallo = clientsFailed || !m.ok;

  if (algunaFallo) {
    const cual =
      clientsFailed && !m.ok
        ? "clientes y membresías"
        : clientsFailed
          ? "clientes"
          : "membresías";
    await sendPushToAdmins({
      title: "⚠️ Sync con problemas",
      body: `Falló: ${cual}. Revisa la app.`,
    });
    return;
  }

  if (cChanged === 0 && mChanged === 0) {
    await sendPushToAdmins({
      title: "✅ Sincronizado",
      body: "Sin cambios nuevos — ya estás al día.",
    });
    return;
  }

  const parts: string[] = [];
  if (cChanged) parts.push(`${c!.inserted} clientes nuevos`);
  if (mChanged) parts.push(`${m.inserted} membresías nuevas`);
  await sendPushToFatima({
    title: "✅ Sincronizado desde FitTune",
    body: parts.join(" · ") || "Datos actualizados",
  });
}

/** Solo clientes con su propia push — se mantiene por compatibilidad. */
export async function syncClientsNow(): Promise<SyncRunSummary> {
  const summary = await runClientsSync("manual");
  if (summary.ok) revalidatePath("/clientes");
  return summary;
}
