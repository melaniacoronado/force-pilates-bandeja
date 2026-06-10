"use server";

/**
 * Importador temporal de un solo uso (cleanup 2026-06-10).
 * Toma los CSVs descargados a mano de FitTune (contactos completo + membresías)
 * y los corre por los MISMOS parsers/upsert del sync (sin Browserbase).
 *
 * ⚠️ TEMPORAL: borrar esta carpeta (src/app/import) cuando termine la carga.
 * El día a día usa el botón "Sincronizar" de /clientes (rango "Hoy").
 */

import { revalidatePath } from "next/cache";
import {
  syncClientsFromCsv,
  type ClientsSyncResult,
} from "@/lib/fitune/sync-clients";
import {
  syncMembershipsFromCsv,
  type MembershipsSyncResult,
} from "@/lib/fitune/sync-memberships";

export interface ImportResult {
  clients?: ClientsSyncResult;
  memberships?: MembershipsSyncResult;
  error?: string;
}

export async function importFromCsvs(
  contactsCsv: string,
  membershipsCsv: string
): Promise<ImportResult> {
  try {
    const out: ImportResult = {};
    // Clientes primero (las membresías matchean por nombre → el cliente debe
    // existir antes).
    if (contactsCsv && contactsCsv.trim().length > 0) {
      out.clients = await syncClientsFromCsv(contactsCsv);
    }
    if (membershipsCsv && membershipsCsv.trim().length > 0) {
      out.memberships = await syncMembershipsFromCsv(membershipsCsv);
    }
    revalidatePath("/clientes");
    return out;
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).replace(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/g,
      ""
    );
    return { error: msg };
  }
}
