"use client";

import { useEffect, useState } from "react";
import { Bell, X } from "lucide-react";

type Status = "loading" | "unsupported" | "denied" | "granted" | "default" | "dismissed";

const DISMISS_KEY = "bandeja:push-dismissed";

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

  if (
    status === "loading" ||
    status === "unsupported" ||
    status === "dismissed" ||
    status === "granted"
  ) {
    return null;
  }

  const isDenied = status === "denied";

  return (
    <div className="flex items-start gap-3 bg-primary-tint dark:bg-primary-tint border border-primary-soft dark:border-primary-soft rounded-2xl px-4 py-3.5 mb-5 animate-fade-slide-in">
      <div className="w-8 h-8 rounded-xl bg-primary text-primary-foreground grid place-items-center flex-shrink-0">
        <Bell className="w-3.5 h-3.5" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-semibold text-foreground">
          {isDenied ? "Notificaciones bloqueadas" : "Activa notificaciones push"}
        </div>
        <div className="text-[12px] text-muted-foreground mt-0.5 leading-relaxed">
          {isDenied
            ? "Actívalas desde los ajustes del navegador para recibir avisos de mensajes nuevos."
            : "Te avisamos al instante cuando llegue un mensaje nuevo."}
        </div>
        {!isDenied && (
          <button
            onClick={handleActivate}
            disabled={busy}
            className="mt-2.5 inline-flex items-center gap-1.5 text-[12px] font-medium px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-all duration-150"
          >
            <Bell className="w-3 h-3" />
            {busy ? "Activando..." : "Activar"}
          </button>
        )}
      </div>
      <button
        onClick={handleDismiss}
        className="text-muted-foreground hover:text-foreground transition-colors flex-shrink-0 p-0.5 rounded-lg hover:bg-muted/50"
        title="Cerrar"
      >
        <X className="w-3.5 h-3.5" />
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
        applicationServerKey: urlBase64ToUint8Array(vapidKey) as BufferSource,
      });
    }

    const subJson = subscription.toJSON();
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: subJson.endpoint, keys: subJson.keys }),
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
