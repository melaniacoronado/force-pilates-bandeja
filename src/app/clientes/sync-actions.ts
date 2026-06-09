"use server";

/**
 * Server Actions para el botón "Sincronizar" de /clientes.
 *
 * Corren del lado del servidor (el service role nunca toca el browser). Disparan
 * la sincronización manual FitTune → app y revalidan la página para que la lista
 * refleje los cambios sin recargar a mano.
 *
 * El botón usa `syncFituneNow`, que corre PRIMERO clientes y LUEGO membresías
 * (las membresías se matchean por nombre, así que el cliente debe existir ya).
 */

import { revalidatePath } from "next/cache";
import { runClientsSync, type SyncRunSummary } from "@/lib/fitune/run-clients-sync";
import {
  runMembershipsSync,
  type MembershipsSyncRunSummary,
} from "@/lib/fitune/run-memberships-sync";
import { sendPushToAdmins, sendPushToFatima } from "@/lib/push";

export interface FituneSyncSummary {
  clients: SyncRunSummary;
  memberships: MembershipsSyncRunSummary;
}

/** Sync combinado: clientes → membresías. Lo usa el botón de /clientes. */
export async function syncFituneNow(): Promise<FituneSyncSummary> {
  // 1. Clientes primero (crea/actualiza los clientes nuevos de FitTune).
  //    notify=false: el push combinado se manda una sola vez al final.
  const clients = await runClientsSync("manual", { notify: false });

  // 2. Membresías después (match por nombre necesita el cliente ya existente).
  //    Corre aunque clientes haya fallado: las membresías de clientes que YA
  //    existían localmente igual pueden sincronizarse.
  const memberships = await runMembershipsSync("manual", { notify: false });

  if (clients.ok || memberships.ok) {
    revalidatePath("/clientes");
  }

  // Una sola notificación combinada (en vez de una por cada parte).
  await sendCombinedPush(clients, memberships).catch(() => undefined);

  return { clients, memberships };
}

async function sendCombinedPush(
  c: SyncRunSummary,
  m: MembershipsSyncRunSummary
): Promise<void> {
  const cChanged = (c.inserted || 0) + (c.updated || 0);
  const mChanged = (m.inserted || 0) + (m.updated || 0);
  const algunaFallo = !c.ok || !m.ok;

  if (algunaFallo) {
    const cual = !c.ok && !m.ok ? "clientes y membresías" : !c.ok ? "clientes" : "membresías";
    await sendPushToAdmins({
      title: "⚠️ Sync con problemas",
      body: `Falló: ${cual}. Revisa la app.`,
    });
    return;
  }

  if (cChanged === 0 && mChanged === 0) {
    // Nada nuevo: solo a admin (Mel), para no spamear a Fátima.
    await sendPushToAdmins({
      title: "✅ Sincronizado",
      body: "Sin cambios nuevos — ya estás al día.",
    });
    return;
  }

  const parts: string[] = [];
  if (cChanged) parts.push(`${c.inserted} clientes nuevos`);
  if (mChanged) parts.push(`${m.inserted} membresías nuevas`);
  await sendPushToFatima({
    title: "✅ Sincronizado desde FitTune",
    body: parts.join(" · ") || "Datos actualizados",
  });
}

/** Solo clientes — se mantiene por compatibilidad / uso puntual. */
export async function syncClientsNow(): Promise<SyncRunSummary> {
  const summary = await runClientsSync("manual");
  if (summary.ok) {
    revalidatePath("/clientes");
  }
  return summary;
}
