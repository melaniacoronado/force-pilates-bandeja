"use server";

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { sesionesFromPaquete } from "@/lib/sesiones";
import type { Package, PaymentMethod, ClassType } from "@/lib/catalog";
// El ejecutor de FitTune se importa dinámicamente para evitar que webpack
// analice playwright-core en build time (es un binario nativo, no bundleable).
// Los imports se resuelven en runtime, solo cuando confirmAction los necesita.

/**
 * Resultado del resolver — viene de la vista clients_with_active_package
 */
export interface ClientMatch {
  id: string;
  nombre: string;
  apellido: string;
  email: string;
  paquete_activo: string | null;
  sesiones_restantes: number | null;
  paquete_vence: string | null;
}

/**
 * Busca clientes por nombre con scoring fuzzy.
 * - Tokeniza el nombre crudo del mensaje
 * - Busca cualquier match en nombre/apellido/email
 * - Sortea por número de tokens que matchean (best match first)
 */
export async function resolveClientByName(
  rawName: string
): Promise<ClientMatch[]> {
  const supabase = createServiceClient();
  const cleaned = rawName.trim();
  if (!cleaned) return [];

  const tokens = cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.toLowerCase());

  if (tokens.length === 0) return [];

  // Construye OR conditions — cualquier token en cualquier campo
  const conditions: string[] = [];
  for (const t of tokens) {
    const escaped = t.replace(/[%_\\]/g, "\\$&");
    conditions.push(`nombre.ilike.%${escaped}%`);
    conditions.push(`apellido.ilike.%${escaped}%`);
    conditions.push(`email.ilike.%${escaped}%`);
  }

  const { data, error } = await supabase
    .from("clients_with_active_package")
    .select(
      "id, nombre, apellido, email, paquete_activo, sesiones_restantes, paquete_vence"
    )
    .or(conditions.join(","));

  if (error) {
    console.error("resolveClientByName error:", error);
    return [];
  }

  // Score: cuántos tokens del input matchean nombre/apellido/email
  const scored = (data ?? []).map((c) => {
    const fullStr = `${c.nombre} ${c.apellido} ${c.email}`.toLowerCase();
    const score = tokens.reduce(
      (acc, t) => acc + (fullStr.includes(t) ? 1 : 0),
      0
    );
    return { client: c as ClientMatch, score };
  });

  scored.sort((a, b) => b.score - a.score);

  // Filtra los que tengan score 0 (no match real, basura del OR)
  return scored.filter((s) => s.score > 0).map((s) => s.client);
}

// ════════════════════════════════════════════════════════════════════════════
// CONFIRMAR / DESCARTAR
// ════════════════════════════════════════════════════════════════════════════

interface ConfirmClientPayload {
  type: "cliente";
  nombre: string;
  apellido: string;
  email: string;
}

interface ConfirmMembershipPayload {
  type: "membresia";
  cliente_id: string;
  paquete: Package;
  precio: number;
  metodo_pago: PaymentMethod;
}

interface ConfirmReservationPayload {
  type: "reserva";
  cliente_id: string;
  clase: ClassType;
  fecha: string;
  hora: string;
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

      // Ejecutar en FitTune (import dinámico para no bundlear playwright)
      const { crearCliente } = await import("@/lib/fitune/executor");
      const fituneResult = await crearCliente({
        nombre: payload.nombre,
        apellido: payload.apellido,
        email: payload.email.toLowerCase(),
      });
      if (!fituneResult.ok) {
        console.warn("[confirmAction] FitTune crearCliente falló:", fituneResult.error, fituneResult.detail);
        // No lanzamos error — Supabase ya registró, Fátima puede hacer el alta en FitTune manualmente
      }
    }

    if (payload.type === "membresia") {
      // Obtener nombre completo del cliente para FitTune
      const { data: clientData } = await supabase
        .from("clients")
        .select("nombre, apellido")
        .eq("id", payload.cliente_id)
        .single();

      const { error } = await supabase.from("memberships").insert({
        client_id: payload.cliente_id,
        paquete: payload.paquete,
        precio: payload.precio,
        metodo_pago: payload.metodo_pago,
        sesiones_totales: sesionesFromPaquete(payload.paquete),
        sesiones_usadas: 0,
      });
      if (error) throw error;

      // Ejecutar en FitTune (import dinámico para no bundlear playwright)
      if (clientData) {
        const { asignarMembresia } = await import("@/lib/fitune/executor");
        const fituneResult = await asignarMembresia({
          cliente_nombre_completo: `${clientData.nombre} ${clientData.apellido}`,
          paquete: payload.paquete,
          metodo_pago: payload.metodo_pago,
        });
        if (!fituneResult.ok) {
          console.warn("[confirmAction] FitTune asignarMembresia falló:", fituneResult.error, fituneResult.detail);
        }
      }
    }

    if (payload.type === "reserva") {
      // Buscar paquete activo del cliente
      const today = new Date().toISOString().slice(0, 10);
      const { data: activeMembership } = await supabase
        .from("memberships")
        .select("*")
        .eq("client_id", payload.cliente_id)
        .gte("fecha_fin", today)
        .order("fecha_fin", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!activeMembership) {
        return {
          ok: false,
          error: "El cliente no tiene paquete activo",
        };
      }

      // Si no es Ilimitado, verifica que queden sesiones
      if (activeMembership.paquete !== "Ilimitado") {
        const restantes =
          (activeMembership.sesiones_totales ?? 0) -
          (activeMembership.sesiones_usadas ?? 0);
        if (restantes <= 0) {
          return {
            ok: false,
            error: "El paquete del cliente ya no tiene sesiones disponibles",
          };
        }
      }

      // Descontar una sesión (excepto Ilimitado)
      if (activeMembership.paquete !== "Ilimitado") {
        const { error: updErr } = await supabase
          .from("memberships")
          .update({
            sesiones_usadas: (activeMembership.sesiones_usadas ?? 0) + 1,
          })
          .eq("id", activeMembership.id);
        if (updErr) throw updErr;
      }

      // Obtener nombre completo del cliente para FitTune
      const { data: clientData } = await supabase
        .from("clients")
        .select("nombre, apellido")
        .eq("id", payload.cliente_id)
        .single();

      // Ejecutar reserva en FitTune (import dinámico para no bundlear playwright)
      if (clientData) {
        const { registrarReserva } = await import("@/lib/fitune/executor");
        const fituneResult = await registrarReserva({
          cliente_nombre_completo: `${clientData.nombre} ${clientData.apellido}`,
          clase: payload.clase,
          fecha: payload.fecha,
          hora: payload.hora,
        });
        if (!fituneResult.ok) {
          console.warn("[confirmAction] FitTune registrarReserva falló:", fituneResult.error, fituneResult.detail);
        }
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
