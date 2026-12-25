/**
 * session-alert.ts
 *
 * Notifica a los admin (vía Web Push) cuando la sesión de FitTune expira, para
 * regenerarla con `npm run fitune:capture` antes de que afecte a la operación.
 *
 * Throttling: máximo 1 alert cada 30 minutos. Importante porque cuando una
 * sesión expira, normalmente hay varios confirms en cola que fallan en
 * cascada — no queremos 10 notifs idénticas.
 */

import { sendPushToAdmins } from "@/lib/push";
import { createServiceClient } from "@/lib/supabase/server";
import { FituneSessionExpiredError } from "./browser";

const THROTTLE_MS = 30 * 60_000; // 30 min

/**
 * Helper: dispara notifySessionExpired (await) y luego lanza la excepción.
 * Reemplaza `throw new FituneSessionExpiredError(reason)` en los sitios donde
 * queremos alertar a los admin antes de propagar el error.
 *
 * Return type `never` — TypeScript entiende que esta función nunca regresa
 * normalmente, así que el caller no necesita un `return` después.
 */
export async function throwSessionExpired(reason: string): Promise<never> {
  await notifySessionExpired(reason).catch((err) =>
    console.error("[session-alert] notify falló pero seguimos:", err)
  );
  throw new FituneSessionExpiredError(reason);
}

export async function notifySessionExpired(reason: string): Promise<void> {
  const supabase = createServiceClient();

  // Lee el último timestamp de alert para throttle
  const { data: session, error: readErr } = await supabase
    .from("fitune_sessions")
    .select("last_alert_at")
    .eq("id", 1)
    .maybeSingle();

  if (readErr) {
    console.error("[session-alert] error leyendo last_alert_at:", readErr);
    // Aún así intentamos mandar el push — mejor un duplicado que silencio
  }

  const lastAlertAt = session?.last_alert_at
    ? new Date(session.last_alert_at).getTime()
    : 0;
  const now = Date.now();

  if (now - lastAlertAt < THROTTLE_MS) {
    const minsAgo = Math.floor((now - lastAlertAt) / 60_000);
    console.log(
      `[session-alert] throttle activo (último alert hace ${minsAgo} min), skip`
    );
    return;
  }

  console.log("[session-alert] enviando alert a admins:", reason);

  try {
    await sendPushToAdmins({
      title: "🔑 Sesión FitTune expirada",
      body: "Corre `npm run fitune:capture` desde tu Mac para regenerarla",
      actionId: null,
    });
  } catch (pushErr) {
    console.error("[session-alert] push error:", pushErr);
    // No actualizamos last_alert_at si falló — para que el próximo intento
    // sí lo mande.
    return;
  }

  // Marca el timestamp para que el throttle entre en efecto
  const { error: updateErr } = await supabase
    .from("fitune_sessions")
    .update({ last_alert_at: new Date().toISOString() })
    .eq("id", 1);

  if (updateErr) {
    console.error("[session-alert] error actualizando last_alert_at:", updateErr);
  }
}
