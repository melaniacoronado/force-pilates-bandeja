"use server";

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { sesionesFromPaquete } from "@/lib/sesiones";
import type { Package, UiPaymentMethod, ClassType } from "@/lib/catalog";
import type { ComboProgress } from "@/lib/types";
import { buildSuccessPushBody, sendPushToFatima } from "@/lib/push";
import { getMexicoToday } from "@/lib/dates";
import { requireUserInAction } from "@/lib/auth/session";
import { IS_DEMO, fituneSuccessResponse } from "@/lib/demo";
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
 * Busca clientes por nombre con scoring ponderado.
 *
 * Problema viejo: con "Ana", la query OR-ilike devolvía 30+ matches con
 * "ana" como substring (Mariana, Susana, ananias@…) y el scoring les daba
 * el mismo peso, produciendo un listado kilométrico en /bandeja.
 *
 * Scoring nuevo por token (suma sobre todos los tokens del input):
 *   +100  exact match con nombre o apellido (token === "Ana" y nombre === "Ana")
 *   +50   prefix match (nombre startsWith token, "Ana" → "Ana García")
 *   +30   email startsWith (token === "ana", email === "ana@...")
 *   +10   infijo en nombre/apellido (Mariana, Susana)
 *   +5    infijo en email
 *
 * Esto deja a "Ana García" arriba de "Susana López", y a "Ana Pérez" arriba
 * de "Mariana Hdz", de forma consistente. Limit duro a 50 para que aun en
 * el peor caso el payload sea razonable.
 */
const MAX_MATCHES = 50;

export async function resolveClientByName(
  rawName: string
): Promise<ClientMatch[]> {
  await requireUserInAction();
  const supabase = createServiceClient();
  const cleaned = rawName.trim();
  if (!cleaned) return [];

  const tokens = cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.toLowerCase());

  if (tokens.length === 0) return [];

  // Construye OR conditions — cualquier token en cualquier campo.
  // El scoring posterior decide relevancia.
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

  const scored = (data ?? []).map((c) => {
    const nombre = (c.nombre ?? "").toLowerCase();
    const apellido = (c.apellido ?? "").toLowerCase();
    const email = (c.email ?? "").toLowerCase();

    let score = 0;
    for (const t of tokens) {
      // Exact
      if (nombre === t || apellido === t) score += 100;
      // Prefix (palabra completa que arranca con el token)
      else if (nombre.startsWith(t) || apellido.startsWith(t)) score += 50;
      // Email prefix
      else if (email.startsWith(t)) score += 30;
      // Infix nombre/apellido
      else if (nombre.includes(t) || apellido.includes(t)) score += 10;
      // Infix email
      else if (email.includes(t)) score += 5;
    }
    return { client: c as ClientMatch, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // Desempate alfabético por nombre + apellido para estabilidad
    const nameA = `${a.client.nombre} ${a.client.apellido}`.toLowerCase();
    const nameB = `${b.client.nombre} ${b.client.apellido}`.toLowerCase();
    return nameA.localeCompare(nameB, "es");
  });

  return scored
    .filter((s) => s.score > 0)
    .slice(0, MAX_MATCHES)
    .map((s) => s.client);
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

/**
 * Combo: varias acciones encadenadas. 3 variantes (`kind`):
 *
 * - "cliente+membresia+reserva" — cliente NUEVO + membresía + reserva.
 *     Lo que existía hasta 2026-05-27. Sin cliente_id (se crea en el flow).
 *
 * - "cliente+membresia" — cliente NUEVO + membresía, SIN reserva.
 *     Variante para "agregar cliente y darle paquete" sin agendar.
 *
 * - "membresia+reserva" — cliente EXISTENTE (cliente_id ya resuelto en UI) +
 *     membresía + reserva. Para "agregar paquete a Mariana y agendarla".
 *
 * El discriminador `kind` decide qué pasos corre confirmCombo/retryCombo.
 */
export type ConfirmComboPayload =
  | {
      type: "combo";
      kind: "cliente+membresia+reserva";
      cliente: { nombre: string; apellido: string; email: string };
      membresia: { paquete: Package; precio: number; metodo_pago: UiPaymentMethod };
      reserva: { clase: ClassType; fecha: string; hora: string };
    }
  | {
      type: "combo";
      kind: "cliente+membresia";
      cliente: { nombre: string; apellido: string; email: string };
      membresia: { paquete: Package; precio: number; metodo_pago: UiPaymentMethod };
    }
  | {
      type: "combo";
      kind: "membresia+reserva";
      cliente_id: string;
      membresia: { paquete: Package; precio: number; metodo_pago: UiPaymentMethod };
      reserva: { clase: ClassType; fecha: string; hora: string };
    };

type ConfirmPayload =
  | ConfirmClientPayload
  | ConfirmMembershipPayload
  | ConfirmReservationPayload
  | ConfirmComboPayload;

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
  supabase: ReturnType<typeof createServiceClient>,
  /** Solo para combo: estado de cada sub-paso. Si no se pasa, asumimos todo OK. */
  comboProgress?: ComboProgress
): Promise<void> {
  try {
    // Resolver nombre del cliente según el shape del payload.
    let clienteNombre: string;
    let clienteEmail: string | undefined;
    let clienteIdToResolve: string | undefined;

    if (payload.type === "cliente") {
      clienteNombre = `${payload.nombre} ${payload.apellido}`.trim();
      clienteEmail = payload.email;
    } else if (payload.type === "combo") {
      if (payload.kind === "membresia+reserva") {
        clienteIdToResolve = payload.cliente_id;
        clienteNombre = "Cliente";
      } else {
        clienteNombre = `${payload.cliente.nombre} ${payload.cliente.apellido}`.trim();
        clienteEmail = payload.cliente.email;
      }
    } else {
      clienteIdToResolve = payload.cliente_id;
      clienteNombre = "Cliente";
    }

    if (clienteIdToResolve) {
      const { data: clientData } = await supabase
        .from("clients")
        .select("nombre, apellido")
        .eq("id", clienteIdToResolve)
        .maybeSingle();
      if (clientData) {
        clienteNombre = `${clientData.nombre} ${clientData.apellido}`.trim();
      }
    }

    // Extraer datos para el body según tipo y kind.
    const paquete =
      payload.type === "membresia"
        ? payload.paquete
        : payload.type === "combo"
          ? payload.membresia.paquete
          : undefined;

    const reservaData = (() => {
      if (payload.type === "reserva") {
        return { clase: payload.clase, fecha: payload.fecha, hora: payload.hora };
      }
      if (payload.type === "combo" && "reserva" in payload) {
        return {
          clase: payload.reserva.clase,
          fecha: payload.reserva.fecha,
          hora: payload.reserva.hora,
        };
      }
      return { clase: undefined, fecha: undefined, hora: undefined };
    })();

    const push = buildSuccessPushBody({
      type: payload.type,
      kind: payload.type === "combo" ? payload.kind : undefined,
      clienteNombre,
      email: clienteEmail,
      paquete,
      clase: reservaData.clase,
      fecha: reservaData.fecha,
      hora: reservaData.hora,
      comboDone:
        payload.type === "combo" && comboProgress
          ? {
              cliente: comboProgress.cliente?.status === "done",
              membresia: comboProgress.membresia?.status === "done",
              reserva: comboProgress.reserva?.status === "done",
            }
          : undefined,
    });

    await sendPushToFatima({
      title: IS_DEMO ? `Demo · ${push.title}` : push.title,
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

/**
 * Helper: pausa entre acciones consecutivas en FitTune. Damos tiempo a que la
 * UI de FitTune indexe al cliente recién creado antes de buscarlo por nombre
 * para asignarle membresía. Empíricamente 2.5s es suficiente; subir si vemos
 * misses.
 */
function sleepMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Helper de inspección de variantes del combo. */
function comboHasCliente(p: ConfirmComboPayload): p is Extract<
  ConfirmComboPayload,
  { kind: "cliente+membresia" | "cliente+membresia+reserva" }
> {
  return p.kind !== "membresia+reserva";
}
function comboHasReserva(p: ConfirmComboPayload): p is Extract<
  ConfirmComboPayload,
  { kind: "cliente+membresia+reserva" | "membresia+reserva" }
> {
  return p.kind !== "cliente+membresia";
}

/**
 * Construye el progreso inicial según qué pasos aplica el kind. Slots no
 * aplicables van como `null` — la UI los esconde y los retries los saltan.
 */
function initialProgressFor(kind: ConfirmComboPayload["kind"]): ComboProgress {
  return {
    cliente:
      kind === "membresia+reserva" ? null : { status: "pending" },
    membresia: { status: "pending" }, // siempre aplica
    reserva:
      kind === "cliente+membresia" ? null : { status: "pending" },
  };
}

/**
 * Flow combo: ejecuta los pasos que aplica el kind.
 *
 * - "cliente+membresia+reserva": insert cliente local → crearCliente → asignarMembresia → registrarReserva.
 * - "cliente+membresia":         insert cliente local → crearCliente → asignarMembresia. NO reserva.
 * - "membresia+reserva":         cliente_id existente → insert membership → asignarMembresia → registrarReserva.
 *
 * Cada paso persiste en pending_actions.combo_progress para retry parcial.
 */
async function confirmCombo(
  pendingId: string,
  payload: ConfirmComboPayload,
  supabase: ReturnType<typeof createServiceClient>
): Promise<{ ok: boolean; error?: string }> {
  const progress = initialProgressFor(payload.kind);
  const includesCliente = comboHasCliente(payload);
  const includesReserva = comboHasReserva(payload);

  // ─── Paso 1: BD local. Resolver/crear cliente_id e insertar membership. ──
  let clienteIdLocal: string;
  let membershipIdLocal: string;
  let membershipRow: { sesiones_usadas: number | null; paquete: string };
  try {
    if (includesCliente) {
      const { data: clienteData, error: clienteErr } = await supabase
        .from("clients")
        .insert({
          nombre: payload.cliente.nombre,
          apellido: payload.cliente.apellido,
          email: payload.cliente.email.toLowerCase(),
        })
        .select("id")
        .single();
      if (clienteErr || !clienteData) throw clienteErr ?? new Error("insert client failed");
      clienteIdLocal = clienteData.id;
    } else {
      // kind=membresia+reserva: el cliente ya existe en BD, vino el id desde UI.
      clienteIdLocal = payload.cliente_id;
    }

    const { data: memData, error: memErr } = await supabase
      .from("memberships")
      .insert({
        client_id: clienteIdLocal,
        paquete: payload.membresia.paquete,
        precio: payload.membresia.precio,
        metodo_pago: payload.membresia.metodo_pago,
        sesiones_totales: sesionesFromPaquete(payload.membresia.paquete),
        sesiones_usadas: 0,
      })
      .select("id, sesiones_usadas, paquete")
      .single();
    if (memErr || !memData) throw memErr ?? new Error("insert membership failed");
    membershipIdLocal = memData.id;
    membershipRow = { sesiones_usadas: memData.sesiones_usadas, paquete: memData.paquete };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[confirmCombo] BD local falló:", msg);
    return { ok: false, error: `No se pudo guardar localmente: ${msg}` };
  }

  // Persistir payload + progreso inicial.
  await supabase
    .from("pending_actions")
    .update({ confirm_payload: payload, combo_progress: progress })
    .eq("id", pendingId);

  // Resolver nombre completo para los pasos de FitTune que buscan al cliente
  // en el chooser. Para kind con cliente nuevo, lo armamos del payload. Para
  // kind con cliente existente, traerlo de BD.
  let nombreCompleto: string;
  if (includesCliente) {
    nombreCompleto = `${payload.cliente.nombre} ${payload.cliente.apellido}`;
  } else {
    const { data: cli } = await supabase
      .from("clients")
      .select("nombre, apellido")
      .eq("id", clienteIdLocal)
      .maybeSingle();
    nombreCompleto = cli ? `${cli.nombre} ${cli.apellido}` : "";
  }

  // ─── Paso 2: FitTune crearCliente (solo si kind incluye cliente) ────────
  const { crearCliente, asignarMembresia, registrarReserva } = await import(
    "@/lib/fitune/executor"
  );

  if (includesCliente) {
    const r1 = await crearCliente({
      nombre: payload.cliente.nombre,
      apellido: payload.cliente.apellido,
      email: payload.cliente.email.toLowerCase(),
    });

    if (r1.ok) {
      progress.cliente = { status: "done" };
    } else {
      progress.cliente = {
        status: "failed",
        error: `${r1.error}${r1.detail ? `: ${r1.detail}` : ""}`.slice(0, 500),
      };
      // Sin cliente en FitTune, los pasos que dependen de él son imposibles.
      progress.membresia = {
        status: "failed",
        error: "Bloqueado: cliente no creado en FitTune",
      };
      if (progress.reserva) {
        progress.reserva = {
          status: "failed",
          error: "Bloqueado: cliente no creado en FitTune",
        };
      }
    }
    await supabase
      .from("pending_actions")
      .update({ combo_progress: progress })
      .eq("id", pendingId);
  }

  // ─── Paso 3: FitTune asignarMembresia ───────────────────────────────────
  const clienteListo =
    !includesCliente || progress.cliente?.status === "done";
  if (clienteListo && progress.membresia?.status !== "failed") {
    if (includesCliente) await sleepMs(2500); // FitTune indexa al cliente nuevo

    const r2 = await asignarMembresia({
      cliente_nombre_completo: nombreCompleto,
      paquete: payload.membresia.paquete,
      metodo_pago: payload.membresia.metodo_pago,
    });

    if (r2.ok) {
      progress.membresia = { status: "done" };
    } else {
      progress.membresia = {
        status: "failed",
        error: `${r2.error}${r2.detail ? `: ${r2.detail}` : ""}`.slice(0, 500),
      };
      if (progress.reserva) {
        progress.reserva = {
          status: "failed",
          error: "Bloqueado: membresía no asignada en FitTune",
        };
      }
    }

    await supabase
      .from("pending_actions")
      .update({ combo_progress: progress })
      .eq("id", pendingId);
  }

  // ─── Paso 4: FitTune registrarReserva (solo si kind incluye reserva) ────
  if (
    includesReserva &&
    progress.membresia?.status === "done" &&
    progress.reserva?.status !== "failed"
  ) {
    await sleepMs(2000);

    const r3 = await registrarReserva({
      cliente_nombre_completo: nombreCompleto,
      clase: payload.reserva.clase,
      fecha: payload.reserva.fecha,
      hora: payload.reserva.hora,
    });

    if (r3.ok) {
      progress.reserva = { status: "done" };
      if (membershipRow.paquete !== "Ilimitado") {
        await supabase
          .from("memberships")
          .update({ sesiones_usadas: (membershipRow.sesiones_usadas ?? 0) + 1 })
          .eq("id", membershipIdLocal);
      }
    } else {
      progress.reserva = {
        status: "failed",
        error: `${r3.error}${r3.detail ? `: ${r3.detail}` : ""}`.slice(0, 500),
      };
    }

    await supabase
      .from("pending_actions")
      .update({ combo_progress: progress })
      .eq("id", pendingId);
  }

  // ─── Cierre: status final ───────────────────────────────────────────────
  // Un paso null cuenta como "n/a" — no entra en allDone ni en failedSteps.
  const stepDone = (s: { status: string } | null) =>
    s === null || s.status === "done";
  const stepFailed = (s: { status: string } | null) =>
    s !== null && s.status === "failed";

  const allDone =
    stepDone(progress.cliente) &&
    stepDone(progress.membresia) &&
    stepDone(progress.reserva);

  const failedSteps: string[] = [];
  if (stepFailed(progress.cliente)) failedSteps.push("cliente");
  if (stepFailed(progress.membresia)) failedSteps.push("membresía");
  if (stepFailed(progress.reserva)) failedSteps.push("reserva");

  await supabase
    .from("pending_actions")
    .update({
      status: allDone ? "confirmed" : "fitune_pending",
      confirmed_at: allDone ? new Date().toISOString() : null,
      fitune_response: allDone ? fituneSuccessResponse() : null,
      fitune_error: allDone
        ? null
        : `Acción parcial — falló: ${failedSteps.join(", ")}`.slice(0, 500),
    })
    .eq("id", pendingId);

  await notifySuccess(payload, supabase, progress);
  revalidatePath("/bandeja");

  if (allDone) return { ok: true };
  return {
    ok: false,
    error: `Acción parcial — falló: ${failedSteps.join(", ")}. Puedes reintentar desde la bandeja.`,
  };
}

export async function confirmAction(
  pendingId: string,
  payload: ConfirmPayload
): Promise<{ ok: boolean; error?: string }> {
  await requireUserInAction();
  const supabase = createServiceClient();

  // Combo tiene flow propio (multi-paso con sub-progreso).
  if (payload.type === "combo") {
    return confirmCombo(pendingId, payload, supabase);
  }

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
        fitune_response: fituneSuccessResponse(),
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
/**
 * Retry parcial para acciones combo. Mira el combo_progress y solo re-intenta
 * los pasos en 'failed' o 'pending'. Respeta los que están 'done' — la
 * intención es no duplicar el trabajo ya hecho en FitTune.
 *
 * Si un paso "anterior" estaba bloqueado (cliente failed → membresía+reserva
 * marcadas failed por dependencia), al reintentar el cliente y pasar, los
 * siguientes se intentan automáticamente porque siguen siendo 'failed'.
 */
async function retryCombo(
  pendingId: string,
  payload: ConfirmComboPayload,
  prevProgress: ComboProgress | null,
  supabase: ReturnType<typeof createServiceClient>
): Promise<{ ok: boolean; error?: string }> {
  const progress: ComboProgress = prevProgress ?? initialProgressFor(payload.kind);
  const includesCliente = comboHasCliente(payload);
  const includesReserva = comboHasReserva(payload);

  // Si el prev progress se quedó sin slots por un kind viejo (migración),
  // reconciliar — asegurar que los slots aplicables existan como mínimo
  // 'pending'. Los slots de pasos NO aplicables al kind quedan null.
  if (includesCliente && progress.cliente === null) {
    progress.cliente = { status: "pending" };
  } else if (!includesCliente) {
    progress.cliente = null;
  }
  if (progress.membresia === null) {
    progress.membresia = { status: "pending" };
  }
  if (includesReserva && progress.reserva === null) {
    progress.reserva = { status: "pending" };
  } else if (!includesReserva) {
    progress.reserva = null;
  }

  const { crearCliente, asignarMembresia, registrarReserva } = await import(
    "@/lib/fitune/executor"
  );

  // Resolver nombre completo del cliente.
  let nombreCompleto: string;
  if (includesCliente) {
    nombreCompleto = `${payload.cliente.nombre} ${payload.cliente.apellido}`;
  } else {
    const { data: cli } = await supabase
      .from("clients")
      .select("nombre, apellido")
      .eq("id", payload.cliente_id)
      .maybeSingle();
    nombreCompleto = cli ? `${cli.nombre} ${cli.apellido}` : "";
  }

  // ── Paso cliente (solo si aplica y no está done) ──
  if (includesCliente && progress.cliente?.status !== "done") {
    const r1 = await crearCliente({
      nombre: payload.cliente.nombre,
      apellido: payload.cliente.apellido,
      email: payload.cliente.email.toLowerCase(),
    });
    progress.cliente = r1.ok
      ? { status: "done" }
      : {
          status: "failed",
          error: `${r1.error}${r1.detail ? `: ${r1.detail}` : ""}`.slice(0, 500),
        };
    await supabase
      .from("pending_actions")
      .update({ combo_progress: progress })
      .eq("id", pendingId);
  }

  // ── Paso membresía ──
  const clienteListo = !includesCliente || progress.cliente?.status === "done";
  if (clienteListo && progress.membresia?.status !== "done") {
    if (includesCliente) await sleepMs(2500);
    const r2 = await asignarMembresia({
      cliente_nombre_completo: nombreCompleto,
      paquete: payload.membresia.paquete,
      metodo_pago: payload.membresia.metodo_pago,
    });
    progress.membresia = r2.ok
      ? { status: "done" }
      : {
          status: "failed",
          error: `${r2.error}${r2.detail ? `: ${r2.detail}` : ""}`.slice(0, 500),
        };
    await supabase
      .from("pending_actions")
      .update({ combo_progress: progress })
      .eq("id", pendingId);
  }

  // ── Paso reserva (solo si aplica) ──
  if (
    includesReserva &&
    progress.membresia?.status === "done" &&
    progress.reserva?.status !== "done"
  ) {
    await sleepMs(2000);
    const r3 = await registrarReserva({
      cliente_nombre_completo: nombreCompleto,
      clase: payload.reserva.clase,
      fecha: payload.reserva.fecha,
      hora: payload.reserva.hora,
    });
    if (r3.ok) {
      progress.reserva = { status: "done" };
      // Decrementar sesiones de la última membership del cliente. Resolver
      // el id según el kind: el confirmCombo creó al cliente (lookup por
      // email) o ya vino en el payload (cliente_id).
      const { data: cli } = includesCliente
        ? await supabase
            .from("clients")
            .select("id")
            .eq("email", payload.cliente.email.toLowerCase())
            .maybeSingle()
        : await supabase
            .from("clients")
            .select("id")
            .eq("id", payload.cliente_id)
            .maybeSingle();
      if (cli) {
        const { data: mem } = await supabase
          .from("memberships")
          .select("id, sesiones_usadas, paquete")
          .eq("client_id", cli.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (mem && mem.paquete !== "Ilimitado") {
          await supabase
            .from("memberships")
            .update({ sesiones_usadas: (mem.sesiones_usadas ?? 0) + 1 })
            .eq("id", mem.id);
        }
      }
    } else {
      progress.reserva = {
        status: "failed",
        error: `${r3.error}${r3.detail ? `: ${r3.detail}` : ""}`.slice(0, 500),
      };
    }
    await supabase
      .from("pending_actions")
      .update({ combo_progress: progress })
      .eq("id", pendingId);
  }

  const stepDone = (s: { status: string } | null) =>
    s === null || s.status === "done";
  const stepFailed = (s: { status: string } | null) =>
    s !== null && s.status === "failed";

  const allDone =
    stepDone(progress.cliente) &&
    stepDone(progress.membresia) &&
    stepDone(progress.reserva);

  const failedSteps: string[] = [];
  if (stepFailed(progress.cliente)) failedSteps.push("cliente");
  if (stepFailed(progress.membresia)) failedSteps.push("membresía");
  if (stepFailed(progress.reserva)) failedSteps.push("reserva");

  await supabase
    .from("pending_actions")
    .update({
      status: allDone ? "confirmed" : "fitune_pending",
      confirmed_at: allDone ? new Date().toISOString() : null,
      fitune_response: allDone ? fituneSuccessResponse() : null,
      fitune_error: allDone
        ? null
        : `Acción parcial — falló: ${failedSteps.join(", ")}`.slice(0, 500),
    })
    .eq("id", pendingId);

  await notifySuccess(payload, supabase, progress);
  revalidatePath("/bandeja");

  if (allDone) return { ok: true };
  return {
    ok: false,
    error: `Sigue fallando: ${failedSteps.join(", ")}`,
  };
}

export async function retryFitune(
  pendingId: string,
  /**
   * Override opcional del payload guardado en BD. Hoy se usa SOLO para combo:
   * el ComboCard manda los valores actuales del form (incluyendo las
   * ediciones que Fátima hizo después del confirm original), porque los
   * pasos failed pueden tener datos distintos a los originales — por ejemplo
   * cambió la hora de la reserva o la clase. Sin este override, el retry
   * reusaba el `confirm_payload` viejo y volvía a fallar con los mismos
   * datos. Cuando viene, se persiste a BD para que los próximos retries
   * también usen los valores corregidos.
   */
  comboOverride?: ConfirmComboPayload
): Promise<{ ok: boolean; error?: string }> {
  await requireUserInAction();
  const supabase = createServiceClient();

  const { data: row, error: fetchErr } = await supabase
    .from("pending_actions")
    .select("status, confirm_payload, combo_progress")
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

  let payload = row.confirm_payload as ConfirmPayload;

  // Combo: si el ComboCard mandó override con ediciones del form, persistirlo
  // a BD y usarlo de aquí en adelante. Solo aplica cuando ambos lados son combo.
  if (
    comboOverride &&
    comboOverride.type === "combo" &&
    payload.type === "combo"
  ) {
    await supabase
      .from("pending_actions")
      .update({ confirm_payload: comboOverride })
      .eq("id", pendingId);
    payload = comboOverride;
  }

  // Combo: retry parcial — solo los pasos en 'failed' o 'pending', respetando
  // los que ya están 'done'.
  if (payload.type === "combo") {
    return retryCombo(
      pendingId,
      payload,
      (row.combo_progress as ComboProgress | null) ?? null,
      supabase
    );
  }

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
      fitune_response: fituneSuccessResponse(),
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
  await requireUserInAction();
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
  await requireUserInAction();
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
