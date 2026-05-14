// Service Worker para Web Push notifications de Force Pilates Bandeja.
// Se registra desde src/components/bandeja/notification-banner.tsx.

self.addEventListener("install", (event) => {
  // Activar este SW inmediatamente, sin esperar a que la pestaña vieja se cierre.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Tomar control de todas las pestañas abiertas.
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {
    title: "Nueva acción pendiente",
    body: "Abre la bandeja para ver el detalle",
    actionId: null,
  };

  try {
    if (event.data) {
      payload = { ...payload, ...event.data.json() };
    }
  } catch (err) {
    // Si el body no es JSON, intentamos como texto plano.
    if (event.data) {
      payload.body = event.data.text();
    }
  }

  const options = {
    body: payload.body,
    icon: "/icon-192.png",
    badge: "/badge-72.png",
    tag: payload.actionId ? `action-${payload.actionId}` : "bandeja-default",
    data: {
      actionId: payload.actionId,
      url: "/bandeja",
    },
    requireInteraction: false,
    // Vibración suave en mobile (ignorada en desktop).
    vibrate: [80, 40, 80],
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const targetUrl = (event.notification.data && event.notification.data.url) || "/bandeja";

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        // Si ya hay una pestaña abierta en /bandeja, enfocarla.
        for (const client of clientList) {
          try {
            const clientUrl = new URL(client.url);
            if (clientUrl.pathname.startsWith("/bandeja") && "focus" in client) {
              return client.focus();
            }
          } catch {
            // ignorar URLs malformadas
          }
        }
        // Si no, abrir una nueva.
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      })
  );
});
