import webpush from "web-push";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * Web Push helper para Force Pilates Bandeja.
 *
 * Uso típico (desde el webhook después de un insert en pending_actions):
 *   await sendPushToFatima({
 *     title: "Nueva reserva",
 *     body: "Maria López — Mat Pilates jueves 7am",
 *     actionId: row.id,
 *   });
 *
 * Si una subscripción está expirada (HTTP 404/410), la borra de la tabla para
 * no seguir intentando.
 */

interface PushPayload {
  title: string;
  body: string;
  actionId?: string | null;
}

let vapidConfigured = false;

function configureVapid() {
  if (vapidConfigured) return;

  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  // El subject es el contacto que el push service usa si hay un problema con
  // los envíos. Sin default: tenerlo hardcodeado dejaba un correo personal en
  // el repo, y en producción debe configurarse igual que las llaves.
  const subject = process.env.VAPID_SUBJECT;

  if (!publicKey || !privateKey || !subject) {
    throw new Error(
      "VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT no configuradas en env"
    );
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);
  vapidConfigured = true;
}

export async function sendPushToFatima(payload: PushPayload): Promise<void> {
  return sendPushFiltered(payload, { adminsOnly: false });
}

/**
 * Envía un push solo a dispositivos marcados como admin (Mel).
 * Para alertas técnicas (sesión expirada, errores) que Fátima no necesita ver.
 *
 * Importante: si nadie tiene is_admin=true en push_subscriptions, esta función
 * loguea y sigue sin error — el sistema no asume que siempre hay un admin.
 */
export async function sendPushToAdmins(payload: PushPayload): Promise<void> {
  return sendPushFiltered(payload, { adminsOnly: true });
}

/**
 * Implementación interna compartida. El filtro adminsOnly decide a quién
 * llega el push.
 */
async function sendPushFiltered(
  payload: PushPayload,
  opts: { adminsOnly: boolean }
): Promise<void> {
  try {
    configureVapid();
  } catch (err) {
    console.warn("[push] VAPID no configurado, skip:", (err as Error).message);
    return;
  }

  const supabase = createServiceClient();

  let query = supabase
    .from("push_subscriptions")
    .select("endpoint, p256dh, auth");

  if (opts.adminsOnly) {
    query = query.eq("is_admin", true);
  }

  const { data: subs, error } = await query;

  if (error) {
    console.error("[push] fetch subscriptions error:", error);
    return;
  }

  if (!subs || subs.length === 0) {
    console.log(
      `[push] no hay subscripciones${opts.adminsOnly ? " admin" : ""}, skip`
    );
    return;
  }

  const body = JSON.stringify({
    title: payload.title,
    body: payload.body,
    actionId: payload.actionId ?? null,
  });

  const results = await Promise.allSettled(
    subs.map((sub) =>
      webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        body
      )
    )
  );

  // Limpiar subscripciones muertas (404 = endpoint inexistente, 410 = gone)
  const deadEndpoints: string[] = [];
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      const err = r.reason as { statusCode?: number; message?: string };
      console.warn(
        "[push] sendNotification fail:",
        err.statusCode,
        err.message
      );
      if (err.statusCode === 404 || err.statusCode === 410) {
        deadEndpoints.push(subs[i].endpoint);
      }
    }
  });

  if (deadEndpoints.length > 0) {
    console.log("[push] limpiando", deadEndpoints.length, "endpoint(s) muertos");
    await supabase
      .from("push_subscriptions")
      .delete()
      .in("endpoint", deadEndpoints);
  }
}

/**
 * Construye un body amigable a partir de un row de pending_actions.
 * "Tipo + entidad" según preferencia de Mel.
 */
export function buildPushBody(action: {
  type: "cliente" | "membresia" | "reserva" | "combo";
  parsed_data: Record<string, unknown>;
}): { title: string; body: string } {
  const data = action.parsed_data as Record<string, string | null | undefined>;

  if (action.type === "combo") {
    // parsed_data del combo tiene { kind, cliente?, cliente_nombre?, membresia, reserva? }
    const root = action.parsed_data as {
      kind?: string;
      cliente?: { nombre?: string | null; apellido?: string | null; email?: string | null } | null;
      cliente_nombre?: string | null;
      membresia?: { paquete?: string | null; paquete_raw?: string | null };
      reserva?: { fecha?: string | null; hora?: string | null } | null;
    };
    const kind = root.kind ?? "cliente+membresia+reserva";
    const hasCliente = kind !== "membresia+reserva";
    const hasReserva = kind !== "cliente+membresia";

    const nombreFull = hasCliente
      ? [root.cliente?.nombre, root.cliente?.apellido].filter(Boolean).join(" ").trim()
      : (root.cliente_nombre ?? "").trim();
    const cliente = nombreFull || (hasCliente ? "Cliente nuevo" : "Cliente");
    const paquete = root.membresia?.paquete ?? root.membresia?.paquete_raw ?? "paquete";
    const when = hasReserva
      ? [root.reserva?.fecha, root.reserva?.hora].filter(Boolean).join(" ")
      : "";

    const title =
      kind === "cliente+membresia"
        ? "🔔 Cliente + membresía"
        : kind === "membresia+reserva"
          ? "🔔 Membresía + reserva"
          : "🔔 Cliente + membresía + reserva";

    return {
      title,
      body: when ? `${cliente} — ${paquete} · ${when}` : `${cliente} — ${paquete}`,
    };
  }

  if (action.type === "cliente") {
    const nombre = [data.nombre, data.apellido].filter(Boolean).join(" ").trim();
    const email = data.email?.trim();
    if (nombre && email) {
      return { title: "🔔 Nuevo cliente", body: `${nombre} — ${email}` };
    }
    if (nombre) {
      return { title: "🔔 Nuevo cliente", body: nombre };
    }
    if (email) {
      return { title: "🔔 Nuevo cliente", body: email };
    }
    return { title: "🔔 Nuevo cliente", body: "Alta de cliente nuevo" };
  }

  if (action.type === "membresia") {
    const cliente = data.cliente_nombre ?? "Cliente";
    const paquete = data.paquete ?? data.paquete_raw ?? "paquete";
    return {
      title: "🔔 Nueva membresía",
      body: `${cliente} — ${paquete}`,
    };
  }

  if (action.type === "reserva") {
    const cliente = data.cliente_nombre ?? "Cliente";
    const clase = data.clase ?? data.clase_raw ?? "clase";
    const fecha = data.fecha ?? "";
    const hora = data.hora ?? "";
    const when = [fecha, hora].filter(Boolean).join(" ");
    return {
      title: "🔔 Nueva reserva",
      body: when ? `${cliente} — ${clase} ${when}` : `${cliente} — ${clase}`,
    };
  }

  return { title: "🔔 Nueva acción pendiente", body: "Abre la bandeja" };
}

/**
 * Construye un body para la notif que confirma que una acción ya quedó
 * registrada en FitTune. Se dispara desde confirmAction / retryFitune en el
 * path de éxito, para que Fátima sepa que puede salirse de la app después de
 * darle swipe — sin tener que quedarse mirando la pantalla esperando.
 *
 * Diseñado para ser corto: iOS trunca a ~80 chars dependiendo del modelo.
 */
export function buildSuccessPushBody(args: {
  type: "cliente" | "membresia" | "reserva" | "combo";
  /** Solo para type='combo': qué variante (afecta título y body). */
  kind?: "cliente+membresia" | "membresia+reserva" | "cliente+membresia+reserva";
  clienteNombre: string;
  email?: string;
  paquete?: string;
  clase?: string;
  fecha?: string;
  hora?: string;
  /** Solo para type='combo': qué sub-pasos quedaron OK. */
  comboDone?: { cliente: boolean; membresia: boolean; reserva: boolean };
}): { title: string; body: string } {
  const cliente = args.clienteNombre.trim() || "Cliente";

  if (args.type === "combo") {
    const kind = args.kind ?? "cliente+membresia+reserva";
    const hasCliente = kind !== "membresia+reserva";
    const hasReserva = kind !== "cliente+membresia";
    const done = args.comboDone ?? { cliente: true, membresia: true, reserva: true };
    // Para evaluar "todo OK", ignoramos los pasos que no aplican al kind.
    const allDone =
      (!hasCliente || done.cliente) &&
      done.membresia &&
      (!hasReserva || done.reserva);

    if (allDone) {
      const when = hasReserva ? [args.fecha, args.hora].filter(Boolean).join(" ") : "";
      const title =
        kind === "cliente+membresia"
          ? "✅ Cliente + membresía"
          : kind === "membresia+reserva"
            ? "✅ Membresía + reserva"
            : "✅ Cliente + membresía + reserva";
      return {
        title,
        body: when
          ? `${cliente} — ${args.paquete ?? "paquete"} · ${when}`
          : `${cliente} — ${args.paquete ?? "paquete"}`,
      };
    }
    // Algo falló: listar lo que sí quedó (solo entre los pasos aplicables).
    const parts: string[] = [];
    if (hasCliente && done.cliente) parts.push("cliente");
    if (done.membresia) parts.push("membresía");
    if (hasReserva && done.reserva) parts.push("reserva");
    const okList = parts.length > 0 ? parts.join(" + ") : "nada";
    return {
      title: "⚠️ Acción parcial",
      body: `${cliente} — OK: ${okList}. Revisa la bandeja.`,
    };
  }

  if (args.type === "cliente") {
    const email = args.email?.trim();
    return {
      title: "✅ Cliente creado",
      body: email ? `${cliente} — ${email}` : cliente,
    };
  }

  if (args.type === "membresia") {
    return {
      title: "✅ Membresía asignada",
      body: `${cliente} — ${args.paquete ?? "paquete"}`,
    };
  }

  if (args.type === "reserva") {
    const when = [args.fecha, args.hora].filter(Boolean).join(" ");
    const claseLabel = args.clase ?? "clase";
    return {
      title: "✅ Reserva registrada",
      body: when ? `${cliente} — ${claseLabel} · ${when}` : `${cliente} — ${claseLabel}`,
    };
  }

  return { title: "✅ Acción procesada", body: "El cambio quedó en FitTune" };
}
