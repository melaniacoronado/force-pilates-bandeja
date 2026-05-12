# FitTune — Mapa Técnico de Flujos

> Generado: 2026-05-11  
> Sesión de mapeo con Fátima (usuaria real) + Mel  
> Base URL: `https://admin.fitune.io`

---

## Índice

1. [Autenticación y estructura](#1-autenticación-y-estructura)
2. [Flujo 1 — Alta de cliente nuevo](#2-flujo-1--alta-de-cliente-nuevo)
3. [Flujo 2 — Asignar membresía / paquete](#3-flujo-2--asignar-membresía--paquete)
4. [Flujo 3 — Registrar reserva en clase](#4-flujo-3--registrar-reserva-en-clase)
5. [Catálogo de membresías Force](#5-catálogo-de-membresías-force)
6. [Gotchas y detalles de UI](#6-gotchas-y-detalles-de-ui)

---

## 1. Autenticación y estructura

- FitTune es una SPA en `admin.fitune.io`
- Fátima tiene sesión activa; el ejecutor debe correr autenticado con sus credenciales o session cookie
- El menú lateral contiene: Inicio · Punto de venta · Calendario · Productos · Membresías · Contactos · Marketing · Analítica · Configuraciones

---

## 2. Flujo 1 — Alta de cliente nuevo

### URLs
| Paso | URL |
|------|-----|
| Lista de contactos | `/app/clients?contactType=all&segment=&page=1` |
| Selección de tipo de alta | `/app/clients/invite` |
| Formulario de alta individual | `/app/clients/single_invite` |
| Perfil del cliente creado | `/app/clients/{client_id}/edit` |

### Pasos

1. Navegar a `/app/clients/single_invite`
2. Llenar campos del formulario **"Añadir un nuevo contacto"**
3. Click en **"Añadir"**

### Campos del formulario

**Sección "Detalles" (visibles por default):**

| Campo | Tipo | Requerido | Placeholder |
|-------|------|-----------|-------------|
| Nombre | text | ✅ | "Ingresa un nombre" |
| Apellido | text | ✅ | "Ingresa un apellido" |
| Correo | email | ✅ | "Ingresa una dirección de correo" |

**Sección "Información adicional" (colapsada por default, expandir con click):**

| Campo | Tipo | Requerido | Notas |
|-------|------|-----------|-------|
| Teléfono | tel | ❌ | Selector de país (🇲🇽 +52 por default) + número |
| Fecha de nacimiento | dropdown | ❌ | Selector "Seleccionar" |
| Género | dropdown | ❌ | Selector "Seleccionar" |

**Sección "Segmento de contacto":**
- Valor default preseleccionado: `Invitado`

### Botón submit
```
Texto: "Añadir"
Posición: abajo a la derecha
```

### ⚠️ Efectos secundarios importantes
- Al hacer click en "Añadir", FitTune **envía automáticamente un correo de invitación** al cliente con sus credenciales de acceso (email + contraseña generada).
- El ejecutor debe advertir a Fátima de esto antes de crear clientes de prueba.

---

## 3. Flujo 2 — Asignar membresía / paquete

### URLs
| Paso | URL |
|------|-----|
| Perfil del cliente | `/app/clients/{client_id}/edit` |
| (El flujo de venta es un panel/modal, no cambia la URL) | — |

### Pasos

1. Navegar a `/app/clients/{client_id}/edit`
2. Hacer click en el tab **"Membresías"**
3. Hacer click en **"+ Nuevo"** (botón azul, arriba derecha)
4. Se abre el panel **"Agregar al carrito"** con subpanel **"Nueva venta"** a la derecha
   - El contacto ya viene prellenado automáticamente
5. En la lista de la izquierda, hacer click en la membresía deseada
   - La membresía muestra `✅ Ya agregado` al seleccionarse
   - El carrito derecho muestra el subtotal
6. Hacer click en **"Continuar con el pago"**
7. Seleccionar el método de pago (tab correspondiente)
8. Hacer click en **"Pagar ahora"** — **1 solo click**, confirma inmediatamente

### Métodos de pago disponibles

| Tab | Campos extra | Uso en Force |
|-----|-------------|--------------|
| Tarjeta | Requiere tarjeta registrada | ❌ No usado |
| Tarjeta offline | — | ❌ No usado |
| Membresía | — | ❌ No aplica aquí |
| **Efectivo** | Ninguno | ✅ Usado |
| **Transferencia bancaria** | Ninguno (solo muestra texto informativo) | ✅ Usado |
| Paypal | — | ❌ No usado |
| Gratis | — | ❌ No usado |

### Resumen del carrito (panel derecho)
```
Contacto: [nombre del cliente]
Items: [membresía seleccionada] × 1 · $[precio]
Subtotal: $[precio]
Descuento: —
Impuesto: —
Total: $[precio]
[Agregar descuento]
[método de pago] · $[precio]
Restante a pagar: $0
[Pagar ahora]
```

---

## 4. Flujo 3 — Registrar reserva en clase

### URLs
| Paso | URL |
|------|-----|
| Calendario | `/app/calendar?date={YYYY-MM-DD}&tab=1` |
| Clase seleccionada | `/app/calendar?date={YYYY-MM-DD}&tab=1&scheduleId={schedule_id}` |

### Pasos

1. Navegar al **Calendario**: `/app/calendar?date={YYYY-MM-DD}&tab=1`
2. Localizar la clase por fecha, hora y nombre (ej: "Buns 🔥f Steel" a las 7:15 AM del lunes)
3. Hacer click en la clase → abre panel lateral derecho
   - La URL se actualiza con `&scheduleId={id}` — este ID identifica la instancia de clase
4. En el panel, usar el buscador **"Añadir contacto"** → escribir nombre o email del cliente
5. Seleccionar el cliente del dropdown resultante
6. FitTune muestra automáticamente:
   - Badge del cliente (ej: `Plan de una vez activo`)
   - Estadísticas: Visitas · Total recibido · Ausencias
   - **"Membresías activas"** con créditos restantes y fecha de expiración
   - **"Pagar con:"** dropdown preseleccionado con la membresía activa
7. (Opcional) Activar checkbox **"Reservar en clases recurrentes"** si aplica
8. Hacer click en **"Confirmar reservación"**

### Panel de clase (info disponible)

| Campo | Valor de ejemplo |
|-------|-----------------|
| Nombre clase | Upper Body 💪 |
| Fecha/hora | mar. 12 may. 2026, 08:15 AM |
| Duración | 45 mins |
| Ubicación | FORCE PILATES STUDIO |
| Precio | $250.00 |
| Capacidad | 0/5 (inscritos/cupo) |

### Tabs del panel de clase

| Tab | Descripción |
|-----|-------------|
| `Reservado X/5` | Lista de clientes reservados |
| `Lista de espera X/5` | Lista de espera |
| `Cancelado N` | Cancelaciones |

### ⚠️ Regla de negocio crítica

**Si el cliente NO tiene membresía activa → NO se puede confirmar la reserva.**  
El ejecutor ya valida esto en la bandeja antes de llegar a este flujo (bloqueo previo).  
FitTune también lo refleja: si no hay membresía activa, el dropdown "Pagar con" estará vacío o sin opciones válidas.

---

## 5. Catálogo de membresías Force

> Observado en: Contactos → Membresías → + Nuevo → panel "Agregar al carrito"

| Nombre en FitTune | Tipo | Precio | Créditos | Notas |
|-------------------|------|--------|----------|-------|
| CLASE DE PRUEBA | Una-vez | $150 | 1 | Oferta Inicial |
| Prueba | Una-vez | $100 | 1 | Oferta Inicial |
| 1 SESION | Una-vez | $250 | 1 | — |
| BDAY🎉 | Una-vez | $3,500 | 5 | Oferta Inicial |
| 4 SESIONES | Una-vez | $1,000 | 4 | — |
| 8 SESIONES | Una-vez | $1,800 | 8 | — |
| 12 SESIONES | Una-vez | $2,700 | 12 | — |
| 16 SESIONES | Una-vez | $3,400 | 16 | — |
| ILIMITADO | Una-vez | $4,000 | ∞ | Sin créditos (ilimitado) |
| PERSONALIZADAS | Una-vez | $1,000 | 1 | Membresía personalizada |

### Mapeo con parser de Gemini (bandeja)

| Nombre en mensaje WhatsApp | Membresía FitTune |
|---------------------------|-------------------|
| "sesión de prueba" / "clase de prueba" | CLASE DE PRUEBA o Prueba |
| "1 sesión" | 1 SESION |
| "4 sesiones" | 4 SESIONES |
| "8 sesiones" | 8 SESIONES |
| "12 sesiones" | 12 SESIONES |
| "16 sesiones" | 16 SESIONES |
| "ilimitado" | ILIMITADO |

---

## 6. Gotchas y detalles de UI

| # | Detalle |
|---|---------|
| 1 | **"Información adicional"** en el formulario de alta está **colapsada por default** — hay que hacer click para expandirla antes de llenar Teléfono |
| 2 | **"Añadir" crea el cliente Y envía correo** automáticamente — no hay opción de "guardar sin enviar" |
| 3 | **"Pagar ahora" es 1 solo click** — confirma inmediatamente (no hay doble confirmación) |
| 4 | **El contacto se prelena en "Nueva venta"** al entrar desde el perfil del cliente — no hay que buscarlo manualmente |
| 5 | **FitTune autoprelena la membresía activa** en "Pagar con" al seleccionar el cliente en el flujo de reserva |
| 6 | **scheduleId en la URL** identifica la instancia exacta de clase — útil para navegación directa |
| 7 | **Capacidad de clases:** se muestra como `X/5` en el calendario (inscritos/cupo máximo) |
| 8 | **"Reservar en clases recurrentes"** reserva la misma clase todos los martes (o el día que corresponda) a la misma hora — usar con precaución desde el ejecutor |
| 9 | **Membresías "activas"** se muestran con badge `Activo` (verde) y créditos restantes — si dice `Vencido` o no aparece, el cliente no puede reservar |
