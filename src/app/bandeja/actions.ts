"use server";

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { sesionesFromPaquete } from "@/lib/sesiones";
import type { Package, UiPaymentMethod, ClassType } from "@/lib/catalog";
import { buildSuccessPushBody, sendPushToFatima } from "@/lib/push";
import { getMexicoToday } from "@/lib/dates";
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
  metodo_pago: UiPaymentMethod;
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

/**
 * Envía un push de confirmación a Fátima después de que la acción quedó OK
 * en FitTune. Fire-safe: cualquier error se loguea y no propaga — un push
 * fallido nunca debe romper el flujo principal de confirmAction/retryFitune.
 *
 * Por qué importa: cuando Fátima le da swipe y se sale de la app, el push
 * llega al iPhone aunque haya cerrado la PWA. Le confirma que "ya pasó" sin
 * tener que volver a abrir /bandeja para verificar.
 */
async function notifySuccess(
  payload: ConfirmPayload,
  supabase: ReturnType<typeof createServiceClient>
): Promise<void> {
  try {
    let clienteNombre: string;

    if (payload.type === "cliente") {
      clienteNombre = `${payload.nombre} ${payload.apellido}`.trim();
    } else {
      const { data: clientData } = await supabase
        .from("clients")
        .select("nombre, apellido")
        .eq("id", payload.cliente_id)
        .maybeSingle();
      clienteNombre = clientData
        ? `${clientData.nombre} ${clientData.apellido}`.trim()
        : "Cliente";
    }

    const push = buildSuccessPushBody({
      type: payload.type,
      clienteNombre,
      email: payload.type === "cliente" ? payload.email : undefined,
      paquete: payload.type === "membresia" ? payload.paquete : undefined,
      clase: payload.type === "reserva" ? payload.clase : undefined,
      fecha: payload.type === "reserva" ? payload.fecha : undefined,
      hora: payload.type === "reserva" ? payload.hora : undefined,
    });

    await sendPushToFatima({
      title: push.title,
      body: push.body,
    });
  } catch (err) {
    console.warn(
      "[notifySuccess] push de éxito falló (no crítico):",
      (err as Error).message
    );
  }
}

/**
 * Ejecuta SOLO la parte de FitTune para un payload dado.
 * No toca Supabase local — asume que esa parte ya está hecha.
 * Usado por confirmAction (primer intento) y retryFitune (después de una falla).
 */
async function executeFituneFromPayload(
  payload: ConfirmPayload
): Promise<{ ok: boolean; error?: string; detail?: string }> {
  if (payload.type === "cliente") {
    const { crearCliente } = await import("@/lib/fitune/executor");
    return crearCliente({
      nombre: payload.nombre,
      apellido: payload.apellido,
      email: payload.email.toLowerCase(),
    });
  }

  if (payload.type === "membresia") {
    const supabase = createServiceClient();
    const { data: clientData } = await supabase
      .from("clients")
      .select("nombre, apellido")
      .eq("id", payload.cliente_id)
      .single();

    if (!clientData) {
      return { ok: false, error: "Cliente no encontrado en Supabase" };
    }

    const { asignarMembresia } = await import("@/lib/fitune/executor");
    return asignarMembresia({
      cliente_nombre_completo: `${clientData.nombre} ${clientData.apellido}`,
      paquete: payload.paquete,
      metodo_pago: payload.metodo_pago,
    });
  }

  if (payload.type === "reserva") {
    const supabase = createServiceClient();
    const { data: clientData } = await supabase
      .from("clients")
      .select("nombre, apellido")
      .eq("id", payload.cliente_id)
      .single();

    if (!clientData) {
      return { ok: false, error: "Cliente no encontrado en Supabase" };
    }

    const { registrarReserva } = await import("@/lib/fitune/executor");
    return registrarReserva({
      cliente_nombre_completo: `${clientData.nombre} ${clientData.apellido}`,
      clase: payload.clase,
      fecha: payload.fecha,
      hora: payload.hora,
    });
  }

  return { ok: false, error: "Tipo de acción desconocido" };
}

export async function confirmAction(
  pendingId: string,
  payload: ConfirmPayload
): Promise<{ ok: boolean; error?: string }> {
  const supabase = createServiceClient();

  try {
    // ─── Paso 1: aplicar cambios locales en Supabase ────────────────────────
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
      // Día calendario en MX, no en UTC — sino rechazamos membresías que
      // vencen hoy a partir de las 18:00 hora local. Ver src/lib/dates.ts.
      const today = getMexicoToday();
      const { data: activeMembership } = await supabase
        .from("memberships")
        .select("*")
        .eq("client_id", payload.cliente_id)
        .gte("fecha_fin", today)
        .order("fecha_fin", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!activeMembership) {
        return { ok: false, error: "El cliente no tiene paquete activo" };
      }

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

      if (activeMembership.paquete !== "Ilimitado") {
        const { error: updErr } = await supabase
          .from("memberships")
          .update({
            sesiones_usadas: (activeMembership.sesiones_usadas ?? 0) + 1,
          })
          .eq("id", activeMembership.id);
        if (updErr) throw updErr;
      }
    }

    // ─── Paso 2: persistir el payload por si tenemos que reintentar ─────────
    // Guardamos ANTES de llamar a FitTune para que si esa parte falla,
    // ya tengamos el payload para el retry desde /bandeja.
    await supabase
      .from("pending_actions")
      .update({ confirm_payload: payload })
      .eq("id", pendingId);

    // ─── Paso 3: ejecutar en FitTune ────────────────────────────────────────
    const fituneResult = await executeFituneFromPayload(payload);

    if (!fituneResult.ok) {
      // Supabase ya está OK; FitTune no. Dejamos la row en 'fitune_pending'
      // para que Fátima pueda darle "Reintentar" desde /bandeja una vez que
      // Mel regenere la sesión (o lo que sea que haya fallado se resuelva).
      console.warn(
        "[confirmAction] FitTune falló, marcando fitune_pending:",
        fituneResult.error,
        fituneResult.detail
      );

      const { error: pendingErr } = await supabase
        .from("pending_actions")
        .update({
          status: "fitune_pending",
          fitune_error: `${fituneResult.error}${fituneResult.detail ? `: ${fituneResult.detail}` : ""}`.slice(0, 500),
        })
        .eq("id", pendingId);

      if (pendingErr) console.error("[confirmAction] update fitune_pending falló:", pendingErr);

      revalidatePath("/bandeja");
      return {
        ok: false,
        error: `Guardado local OK, pero FitTune no procesó (${fituneResult.error}). Puedes reintentar desde la bandeja.`,
      };
    }

    // ─── Paso 4: todo OK ────────────────────────────────────────────────────
    const { error: pendingErr } = await supabase
      .from("pending_actions")
      .update({
        status: "confirmed",
        confirmed_at: new Date().toISOString(),
        fitune_response: {},
      })
      .eq("id", pendingId);

    if (pendingErr) throw pendingErr;

    // Push de confirmación a Fátima — le permite cerrar la app después del
    // swipe sabiendo que va a llegar la notif cuando FitTune termine.
    // Awaited a propósito: en Vercel serverless, fire-and-forget puede
    // morir cuando la función retorna. Es ~500ms-1s extra.
    await notifySuccess(payload, supabase);

    revalidatePath("/bandeja");
    return { ok: true };
  } catch (err) {
    console.error("confirmAction error:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return { ok: false, error: message };
  }
}

/**
 * Reintenta SOLO la parte de FitTune para una acción en estado 'fitune_pending'.
 * Lee el confirm_payload guardado y vuelve a llamar al executor.
 * NO toca la parte local (clients/memberships/sesiones_usadas) porque ya está
 * persistida desde el confirmAction original.
 */
export async function retryFitune(
  pendingId: string
): Promise<{ ok: boolean; error?: string }> {
  const supabase = createServiceClient();

  const { data: row, error: fetchErr } = await supabase
    .from("pending_actions")
    .select("status, confirm_payload")
    .eq("id", pendingId)
    .maybeSingle();

  if (fetchErr || !row) {
    return { ok: false, error: "No se encontró la acción" };
  }

  if (row.status !== "fitune_pending") {
    return {
      ok: false,
      error: `La acción está en estado ${row.status}, no se puede reintentar`,
    };
  }

  if (!row.confirm_payload) {
    return {
      ok: false,
      error: "No hay payload guardado para reintentar",
    };
  }

  const payload = row.confirm_payload as ConfirmPayload;
  const fituneResult = await executeFituneFromPayload(payload);

  if (!fituneResult.ok) {
    await supabase
      .from("pending_actions")
      .update({
        fitune_error: `${fituneResult.error}${fituneResult.detail ? `: ${fituneResult.detail}` : ""}`.slice(0, 500),
      })
      .eq("id", pendingId);

    revalidatePath("/bandeja");
    return {
      ok: false,
      error: `FitTune sigue fallando: ${fituneResult.error}`,
    };
  }

  // Éxito: marcamos confirmed
  await supabase
    .from("pending_actions")
    .update({
      status: "confirmed",
      confirmed_at: new Date().toISOString(),
      fitune_response: {},
      fitune_error: null,
    })
    .eq("id", pendingId);

  // Push de confirmación (misma lógica que confirmAction). Útil sobre todo
  // para retries: Fátima probablemente está ocupada con otra cosa, y el push
  // le confirma que ya quedó sin tener que volver a abrir la bandeja.
  await notifySuccess(payload, supabase);

  revalidatePath("/bandeja");
  return { ok: true };
}

/**
 * Marca una acción 'fitune_pending' como 'confirmed' SIN llamar a FitTune.
 * Para cuando Fátima procesó el caso a mano en su navegador y solo quiere
 * sacar el row de la bandeja.
 */
export async function markDoneManually(
  pendingId: string
): Promise<{ ok: boolean; error?: string }> {
  const supabase = createServiceClient();

  const { error } = await supabase
    .from("pending_actions")
    .update({
      status: "confirmed",
      confirmed_at: new Date().toISOString(),
      fitune_response: { manual: true },
    })
    .eq("id", pendingId)
    .eq("status", "fitune_pending");

  if (error) {
    return { ok: false, error: error.message };
  }

  revalidatePath("/bandeja");
  return { ok: true };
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
