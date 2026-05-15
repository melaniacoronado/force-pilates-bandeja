# Roadmap de resiliencia — force-pilates-bandeja

Documento vivo con las mejoras de resiliencia identificadas, ordenadas por
prioridad (1 = más urgente, 5 = nice-to-have). Cada sección incluye qué problema
resuelve, esfuerzo estimado, archivos involucrados y un plan de implementación
concreto.

## Estado actual (al 2026-05-14)

Lo que **YA** tiene resiliencia:

- **Gemini parser:** 3 intentos con backoff 1s/2s/4s en `src/lib/parser.ts`,
  solo reintenta errores transitorios (5xx, 429, network).
- **Webhook idempotente:** upsert por `whatsapp_message_id` evita duplicados
  si Meta reintenta el webhook.
- **Fallback row:** si Gemini falla después de retries, igual se inserta un
  row con `status='error'` para que Fátima no pierda el mensaje.
- **Web Push:** auto-limpia subscripciones muertas (404/410).
- **Supabase Realtime:** auto-reconnect built-in del SDK.
- **✅ Detección + alerta de sesión FitTune expirada** (ver punto 1 — implementado 2026-05-14).
- **✅ Estado `fitune_pending` + retry desde /bandeja** (corolario del punto 1 — implementado 2026-05-14).

Lo que **NO** tiene resiliencia y se cubre en este documento.

---

## 1. Detección + alerta de sesión FitTune expirada ✅ IMPLEMENTADO 2026-05-14

**Prioridad:** ✅ Listo.
**Esfuerzo real:** ~1.5 horas (más de lo estimado — descubrimos el bug del row marcado como confirmed cuando FitTune falla y lo arreglamos también).

### Problema

El `storageState` de admin.fitune.io expira cada 1-2 semanas. Hoy nadie se
entera hasta que un row falla en /bandeja con error "Sesión FitTune expirada"
o similar. Fátima ve el error, le avisa a Mel por WhatsApp, Mel corre el
script de captura, vuelve a jalar. Fricción humana evitable.

### Solución

Cuando el executor detecte que la sesión expiró (login redirect, "Just a
moment..." persistente, 401 de FitTune), mandar push automático a Mel
ANTES de que Fátima reporte el problema.

### Plan

1. En `src/lib/fitune/auth.ts`, en `ensureFituneSession()`, detectar
   signals de expiración:
   - URL final es `/login` (redirect)
   - Página tiene texto "Iniciar sesión" o similar
   - Body responde 401/403

2. Cuando detecte, llamar `sendPushToFatima({title, body, ...})` pero con
   un destino diferente — necesitamos una tabla `admin_push_subscriptions`
   o un flag `is_admin` en `push_subscriptions` para que Mel reciba estos
   alerts en su cel, no solo Fátima.

3. Body del push: "🔑 Sesión FitTune expirada — corre `npm run fitune:capture`".

4. Throttle: no mandar más de 1 alert cada 30 min para no spammear si
   varias confirmaciones fallan en cadena.

### Archivos involucrados (entregados)

- `src/lib/fitune/auth.ts` — usa `throwSessionExpired` en lugar de throw directo
- `src/lib/fitune/session-alert.ts` — nuevo: `notifySessionExpired` + `throwSessionExpired` con throttle de 30 min
- `src/lib/push.ts` — agregado `sendPushToAdmins()` con filtro `is_admin = true`
- `supabase/migrations/20260514_admin_alerts.sql` — `is_admin` en push_subscriptions, `last_alert_at` en fitune_sessions

### Bonus también entregado

- `src/app/bandeja/actions.ts` — `confirmAction` ahora marca `fitune_pending` cuando falla FitTune (en vez de confirmed). Nuevas server actions `retryFitune` y `markDoneManually`. Helper `executeFituneFromPayload` para no duplicar lógica.
- `src/components/bandeja/action-card.tsx` — `RetryCard` rojo con botones Reintentar / Marcar a mano.
- `src/app/bandeja/page.tsx` y `bandeja-client.tsx` — query y Realtime incluyen `fitune_pending`.
- `supabase/migrations/20260514_fitune_pending.sql` — `fitune_pending` en enum + `confirm_payload jsonb`.

---

## 2. Retries en el executor de FitTune

**Prioridad:** 🔴 Alta — confirmaciones fallidas hacen que Fátima dude del sistema.
**Esfuerzo estimado:** 1-2 horas.

### Problema

El executor pasa por varios pasos remotos (Browserbase, Cloudflare, FitTune)
y cualquiera puede tener un glitch transitorio. Hoy si Browserbase devuelve
503 o el navegador timeout en un selector, la confirmación falla y Fátima
tiene que volver a darle Confirmar manualmente.

### Solución

Política de retry por sub-paso, no del flujo completo:

| Sub-paso                | Política                                  |
| ----------------------- | ----------------------------------------- |
| Crear sesión Browserbase | 2 retries, backoff 1s/3s                 |
| Conectar Playwright CDP | 2 retries, backoff 500ms/2s              |
| Pasar Cloudflare        | NO retry — si bloquea, abortar y alert   |
| Navegar a admin.fitune  | 1 retry con `goto` timeout extendido     |
| Click/fill específico   | Playwright auto-waiting ya cubre esto    |
| Submit + assertion final | 1 retry del flujo completo, solo si error transitorio |

### Plan

1. En `src/lib/fitune/browser.ts`, envolver `createSession()` y
   `connectOverCDP()` en helper `withRetry(fn, opts)` similar al de
   `parser.ts`.

2. En `src/lib/fitune/executor.ts`, para cada flujo (`crearCliente`,
   `asignarMembresia`, `registrarReserva`), envolver el bloque crítico
   en try/catch con clasificación:
   - Si `error.message` incluye "Timeout" / "ECONNRESET" / "503" → transient
   - Si incluye "Selector not found" / "Cliente no existe" → permanent
   - Si es Cloudflare → permanent + trigger alert (ver punto 1)

3. Para el retry del flujo completo: **importante** considerar idempotencia
   (ver punto 3). Sin idempotencia, retry puede crear duplicados en FitTune.

### Archivos involucrados

- `src/lib/fitune/browser.ts`
- `src/lib/fitune/executor.ts`
- (nuevo) `src/lib/fitune/with-retry.ts` — helper compartido

---

## 3. Idempotencia en operaciones de FitTune

**Prioridad:** 🟡 Media — solo importa si vamos a hacer retry agresivo (punto 2)
**Esfuerzo estimado:** 2-3 horas.

### Problema

FitTune no tiene API ni un mecanismo nativo de idempotencia. Si el executor
crea un cliente, pero la respuesta de FitTune se pierde por timeout, no
podemos saber si el cliente se creó o no. Si reintentamos, riesgo de duplicar.

### Solución por flujo

**`crearCliente`:**
- ANTES de crear: navegar a `/admin/app/clients` y buscar por email exacto.
- Si encuentra match: extraer `fitune_client_id` del row, marcar acción
  como "ya existía", devolver `{ok: true, fitune_id, was_duplicate: true}`.
- Si no encuentra: proceder con la creación normal.
- Después de crear: re-buscar por email para confirmar y capturar el `fitune_id`.

**`asignarMembresia`:**
- Listar membresías activas del cliente.
- Si ya tiene una idéntica (mismo paquete, misma fecha de inicio, mismo precio)
  creada en los últimos 5 minutos, considerar duplicado y skip.
- Si no, crear normal.
- Decisión de producto: ¿es OK que el cliente tenga 2 paquetes activos del
  mismo tipo? Probablemente NO — confirmar con Fátima.

**`registrarReserva`:**
- ANTES de crear: query "Reservas del cliente X" filtradas por fecha y clase.
- Si ya existe una reserva matching (cliente + clase + fecha + hora), skip
  como duplicado.
- Si no, crear normal.

### Plan

1. Para cada uno, definir un helper `findExisting{Cliente|Membresia|Reserva}(supabase, params)` que use Playwright en admin.fitune.io para buscar.

2. Cachear el `fitune_client_id` en la tabla local `clients` (ya existe la
   columna). Si ya tenemos el id, podemos saltarnos la búsqueda en FitTune.

3. Agregar a `pending_actions.fitune_response` un campo `was_idempotent_skip: boolean` para que /bandeja muestre "Ya existía en FitTune ✓" en lugar de "Creado ✓" cuando aplique.

### Archivos involucrados

- `src/lib/fitune/executor.ts`
- `src/lib/fitune/find-existing.ts` — nuevo módulo
- Posible columna nueva en `pending_actions.fitune_response`

### Riesgo

Las búsquedas previas agregan tiempo al executor (cada confirm tarda más).
Vale la pena solo si el costo de duplicar en FitTune es alto. Decisión: alto
para clientes, medio para reservas, bajo para membresías.

---

## 4. Retries en queries críticas de Supabase

**Prioridad:** 🟢 Baja — Supabase es muy estable, raro fallar.
**Esfuerzo estimado:** 30 minutos.

### Problema

Si Supabase tiene un glitch de red o de su lado, los inserts/queries fallan
y el error burbujea hasta el usuario. Hoy no hay retry.

### Solución

Helper genérico `withSupabaseRetry(fn)` que reintenta 2 veces con 500ms de
espera entre intentos, **solo** en errores que parezcan transitorios:

- `error.code === '503'`
- `error.message.includes('fetch failed')`
- `error.message.includes('timeout')`

NO reintentar:
- Constraint violations (23xxx)
- Permission denied (42501)
- Cualquier 4xx que no sea timeout

### Queries que vale la pena envolver

- `pending_actions.insert/upsert` (en el webhook)
- `pending_actions.update` (al confirmar acción)
- `fitune_sessions.select` (al cargar storageState)
- `clients.upsert` (al sincronizar con FitTune)

### Archivos involucrados

- (nuevo) `src/lib/supabase/with-retry.ts`
- `src/app/api/whatsapp/webhook/route.ts`
- `src/lib/fitune/browser.ts`
- Server actions de confirm en `/bandeja`

---

## 5. UI: highlight cuando Gemini devolvió valores fuera de catálogo

**Prioridad:** 🟢 Baja — UX polish, no es bug.
**Esfuerzo estimado:** 30 minutos.

### Problema

El parser tiene campos `paquete_raw` y `clase_raw` para cuando Gemini no
encuentra el valor en el catálogo. Hoy /bandeja muestra estos campos como
data plana, sin warning visual. Fátima podría confirmar una acción con
`paquete: null, paquete_raw: "10 clases"` sin darse cuenta de que va a
romper en FitTune.

### Solución

En `ActionCard`, cuando `parsed_data.paquete === null && parsed_data.paquete_raw`
(o equivalente con clase), mostrar:

- Un badge naranja "⚠️ Fuera de catálogo"
- El valor crudo destacado
- Un dropdown/picker para que Fátima elija el valor correcto del catálogo
  antes de confirmar.

### Archivos involucrados

- `src/components/bandeja/action-card.tsx`

---

## 6. (Bonus) Cola asíncrona con cron para mensajes irrecuperables

**Prioridad:** ⚪ Muy baja — solo si llegamos a tener errores recurrentes.
**Esfuerzo estimado:** 3-4 horas.

### Problema

Si un mensaje falla TODO (Gemini retries + insert de fallback también
falla), hoy se pierde. Probabilidad realmente baja.

### Solución

- Tabla `failed_messages(id, raw_payload, attempts, last_error, created_at)`
- En el webhook, antes de cualquier procesamiento, INSERT el raw payload acá
- Después del procesamiento exitoso, DELETE el row de failed_messages
- Cron job Vercel cada 5 min: reprocesar mensajes pendientes con attempts < 5

### Archivos involucrados

- `supabase/migrations/{fecha}_failed_messages.sql`
- `src/app/api/whatsapp/webhook/route.ts` — insertar al inicio, borrar al final
- `src/app/api/cron/retry-failed/route.ts` — endpoint cron
- `vercel.json` — schedule del cron

---

## Mejoras NO incluidas (decisiones explícitas)

- **Retry de Web Push a FCM/APNs cuando devuelven 5xx:** probabilidad bajísima,
  impacto bajo (Fátima abre /bandeja igual y ve el row). Skip.
- **Circuit breaker en lugar de retry naive:** overkill para este volumen
  de tráfico. Skip salvo que crezcamos 10x.
- **Distributed tracing / observability completa:** Vercel logs son
  suficientes a esta escala.

---

## Orden sugerido de implementación

1. **Detección de sesión expirada (punto 1)** — 30 min, mata una fricción operacional grande
2. **Retries en executor de FitTune (punto 2)** — 1-2 horas, sube la confiabilidad de confirms
3. **Retries en Supabase (punto 4)** — 30 min, hardening barato
4. **Highlight de catálogo drift (punto 5)** — 30 min, mejora UX para Fátima
5. **Idempotencia FitTune (punto 3)** — 2-3 horas, solo si vemos duplicados en prod
6. **Cola asíncrona (punto 6)** — solo si lo anterior no es suficiente

Total estimado para 1-4: **~3 horas**. Para todo (5 y 6 incluidos): **~7 horas**.
