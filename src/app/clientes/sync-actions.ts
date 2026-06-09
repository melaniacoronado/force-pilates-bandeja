"use server";

/**
 * Server Action para el botón "Sincronizar" de /clientes.
 *
 * Corre del lado del servidor (el secreto del cron / service role nunca toca el
 * browser). Dispara la sincronización manual y revalida la página para que la
 * lista refleje los clientes nuevos sin recargar a mano.
 */

import { revalidatePath } from "next/cache";
import { runClientsSync, type SyncRunSummary } from "@/lib/fitune/run-clients-sync";

export async function syncClientsNow(): Promise<SyncRunSummary> {
  const summary = await runClientsSync("manual");
  if (summary.ok) {
    revalidatePath("/clientes");
  }
  return summary;
}
