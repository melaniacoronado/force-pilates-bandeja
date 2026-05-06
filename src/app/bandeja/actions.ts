"use server";

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { sesionesFromPaquete } from "@/lib/sesiones";
import type { Package, PaymentMethod, ClassType } from "@/lib/catalog";

/**
 * Confirma una acción pendiente.
 * Recibe los datos editados por el usuario en el form (pueden diferir
 * del parsed_data original — el usuario es la fuente de verdad).
 */

interface ConfirmClientPayload {
  type: "cliente";
  nombre: string;
  apellido: string;
  email: string;
}

interface ConfirmMembershipPayload {
  type: "membresia";
  cliente_id: string; // resuelto en UI
  paquete: Package;
  precio: number;
  metodo_pago: PaymentMethod;
}

interface ConfirmReservationPayload {
  type: "reserva";
  cliente_id: string;
  clase: ClassType;
  fecha: string; // ISO YYYY-MM-DD
  hora: string; // HH:mm
}

type ConfirmPayload =
  | ConfirmClientPayload
  | ConfirmMembershipPayload
  | ConfirmReservationPayload;

export async function confirmAction(
  pendingId: string,
  payload: ConfirmPayload
): Promise<{ ok: boolean; error?: string }> {
  const supabase = createServiceClient();

  try {
    if (payload.type === "cliente") {
      const { error } = await supabase.from("clients").insert({
        nombre: payload.nombre,
        apellido: payload.apellido,
        email: payload.email.toLowerCase(),
      });
      if (error) throw error;
    }

    if (payload.type === "membresia") {
      const { error } = await supabase.from("memberships").insert({
        client_id: payload.cliente_id,
        paquete: payload.paquete,
        precio: payload.precio,
        metodo_pago: payload.metodo_pago,
        sesiones_totales: sesionesFromPaquete(payload.paquete),
        sesiones_usadas: 0,
      });
      if (error) throw error;
    }

    if (payload.type === "reserva") {
      // Por ahora solo registramos en pending_actions como confirmada.
      // Cuando exista el ejecutor de FitTune, aquí va la llamada real.
      // Y se descuenta una sesión del paquete activo.
      const { data: activeMembership } = await supabase
        .from("memberships")
        .select("*")
        .eq("client_id", payload.cliente_id)
        .gte("fecha_fin", new Date().toISOString().slice(0, 10))
        .order("fecha_fin", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!activeMembership) {
        return { ok: false, error: "El cliente no tiene paquete activo" };
      }

      // Descontar una sesión si no es Ilimitado
      if (activeMembership.paquete !== "Ilimitado") {
        await supabase
          .from("memberships")
          .update({ sesiones_usadas: (activeMembership.sesiones_usadas ?? 0) + 1 })
          .eq("id", activeMembership.id);
      }
    }

    // Marcar acción como confirmada
    const { error: pendingErr } = await supabase
      .from("pending_actions")
      .update({
        status: "confirmed",
        confirmed_at: new Date().toISOString(),
      })
      .eq("id", pendingId);

    if (pendingErr) throw pendingErr;

    revalidatePath("/bandeja");
    return { ok: true };
  } catch (err) {
    console.error("confirmAction error:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return { ok: false, error: message };
  }
}

export async function discardAction(
  pendingId: string
): Promise<{ ok: boolean; error?: string }> {
  const supabase = createServiceClient();

  const { error } = await supabase
    .from("pending_actions")
    .update({
      status: "discarded",
      confirmed_at: new Date().toISOString(),
    })
    .eq("id", pendingId);

  if (error) {
    return { ok: false, error: error.message };
  }

  revalidatePath("/bandeja");
  return { ok: true };
}

/**
 * Resuelve un nombre crudo (ej: "Mariana López") a un client_id.
 * Devuelve array de matches por si hay ambigüedad (3 Pablos).
 */
export async function resolveClientByName(rawName: string) {
  const supabase = createServiceClient();
  const tokens = rawName
    .trim()
    .split(/\s+/)
    .map((t) => t.toLowerCase());

  if (tokens.length === 0) return [];

  // Buscar por nombre o apellido que contenga cualquiera de los tokens
  const { data } = await supabase
    .from("clients_with_active_package")
    .select("*")
    .or(
      tokens
        .map(
          (t) =>
            `nombre.ilike.%${t}%,apellido.ilike.%${t}%,email.ilike.%${t}%`
        )
        .join(",")
    );

  return data ?? [];
}
