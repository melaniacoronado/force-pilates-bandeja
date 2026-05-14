"use client";

import { useEffect, useState } from "react";
import { Bell, X } from "lucide-react";

type Status = "loading" | "unsupported" | "denied" | "granted" | "default" | "dismissed";

const DISMISS_KEY = "bandeja:push-dismissed";

/**
 * Banner para activar Web Push notifications.
 *
 * Aparece arriba de /bandeja cuando:
 *   - El browser soporta Web Push, Y
 *   - El permiso es "default" (nunca preguntado), Y
 *   - El usuario no lo ha cerrado en esta máquina (localStorage)
 *
 * Al activarlo: pide permiso → registra el SW → suscribe al push manager →
 * manda la subscripción a /api/push/subscribe.
 */
export function NotificationBanner() {
  const [status, setStatus] = useState<Status>("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      setStatus("unsupported");
      return;
    }

    if (Notification.permission === "granted") {
      // Ya tiene permiso — confirmamos que hay subscripción activa.
      ensureSubscribed().then((ok) => setStatus(ok ? "granted" : "default"));
      return;
    }

    if (Notification.permission === "denied") {
      setStatus("denied");
      return;
    }

    if (localStorage.getItem(DISMISS_KEY) === "1") {
      setStatus("dismissed");
      return;
    }

    setStatus("default");
  }, []);

  async function handleActivate() {
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setStatus(permission === "denied" ? "denied" : "default");
        return;
      }

      const ok = await ensureSubscribed();
      setStatus(ok ? "granted" : "default");
    } catch (err) {
      console.error("[banner] activate error:", err);
      setStatus("default");
    } finally {
      setBusy(false);
    }
  }

  function handleDismiss() {
    localStorage.setItem(DISMISS_KEY, "1");
    setStatus("dismissed");
  }

  // No renderizar si: cargando, no soportado, dismissed, o ya activado.
  if (status === "loading" || status === "unsupported" || status === "dismissed" || status === "granted") {
    return null;
  }

  const isDenied = status === "denied";

  return (
    <div className="flex items-start gap-3 bg-primary-tint border border-primary-soft rounded-2xl px-4 py-3.5 mb-6">
      <div className="w-9 h-9 rounded-lg bg-primary text-primary-foreground grid place-items-center flex-shrink-0">
        <Bell className="w-4 h-4" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-foreground">
          {isDenied ? "Notificaciones bloqueadas" : "Activa notificaciones"}
        </div>
        <div className="text-xs text-muted-foreground mt-0.5">
          {isDenied
            ? "Tienes que activarlas desde los ajustes de tu navegador para recibir avisos cuando llegue un mensaje nuevo."
            : "Te avisamos en cuanto llegue un mensaje nuevo, sin tener la bandeja abierta."}
        </div>
        {!isDenied && (
          <button
            onClick={handleActivate}
            disabled={busy}
            className="mt-2.5 inline-flex items-center gap-2 text-xs font-medium px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50 transition"
          >
            <Bell className="w-3.5 h-3.5" />
            {busy ? "Activando..." : "Activar notificaciones"}
          </button>
        )}
      </div>
      <button
        onClick={handleDismiss}
        className="text-muted-foreground hover:text-foreground transition flex-shrink-0"
        title="Cerrar"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────────

async function ensureSubscribed(): Promise<boolean> {
  const vapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!vapidKey) {
    console.error("[banner] NEXT_PUBLIC_VAPID_PUBLIC_KEY missing");
    return false;
  }

  try {
    const registration = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;

    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        // Cast porque el tipo de Uint8Array en lib.dom moderno es ArrayBufferLike,
        // pero subscribe() espera BufferSource estricto. En runtime es válido.
        applicationServerKey: urlBase64ToUint8Array(vapidKey) as BufferSource,
      });
    }

    const subJson = subscription.toJSON();
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: subJson.endpoint,
        keys: subJson.keys,
      }),
    });

    if (!res.ok) {
      console.error("[banner] /api/push/subscribe failed:", res.status);
      return false;
    }

    return true;
  } catch (err) {
    console.error("[banner] subscribe error:", err);
    return false;
  }
}

/** VAPID key viene como base64url. Hay que convertirla a Uint8Array. */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; ++i) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}
