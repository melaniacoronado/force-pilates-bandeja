# Force Pilates — Bandeja de acciones

Sistema interno de Force Pilates Studio para que Fátima procese acciones que
llegan por reenvío de mensajes de WhatsApp / Instagram y las ejecute en FitTune
con un click.

**Tres tipos de acciones soportadas:**

1. **Agregar cliente** — disparado por mensajes tipo "agrego tu usuario X, correo Y"
2. **Agregar membresía** — "te agrego paquete de N clases con pago Z"
3. **Reservar clase** — "te agendo reserva para clase X el día/hora Y"

---

## Stack

- **Next.js 14** (App Router) + **TypeScript** + **Tailwind** + **shadcn/ui**
- **Supabase** (Postgres + auth + Realtime)
- **Google Gemini API** (parser de mensajes en lenguaje natural — tier gratis)
- **WhatsApp Business API** (Meta Cloud API) — webhook que recibe reenvíos

---

## Setup paso a paso

### 1. Instalar dependencias

```bash
cd force-pilates-bandeja
npm install
```

### 2. Agregar componentes de shadcn

Estos componentes se usan en la UI. Acepta los valores por default:

```bash
npx shadcn@latest add button card input label select badge tabs dialog
```

> Si el CLI te pregunta "Would you like to use a different theme?" → No.
> Ya está configurado con la paleta Force.

### 3. Crear el proyecto en Supabase

1. Ve a [app.supabase.com](https://app.supabase.com) → New project.
2. Nómbralo `force-pilates-bandeja`. Elige región **East US** o **Mexico**.
3. Cuando esté listo, ve a **SQL Editor** → New query.
4. Copia y pega todo el contenido de [`supabase/schema.sql`](./supabase/schema.sql) → Run.
   Esto crea las tablas, vistas, RLS y datos seed para pruebas.
5. Ve a **Settings → API** y copia:
   - `Project URL` → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon public` → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `service_role` → `SUPABASE_SERVICE_ROLE_KEY` (⚠️ secreto)

### 4. Generar Google AI Studio API key (Gemini)

1. Ve a [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
2. Sign in con tu cuenta Google.
3. **Create API key** → "Create API key in new project".
4. Copia la key (empieza con `AIza...`).
5. Ponla en `.env.local` como `GOOGLE_AI_API_KEY`.

> **Costo:** $0. Tier gratis cubre 1,500 requests/día y 1M tokens/min — más
> que suficiente para Force. No requiere tarjeta de crédito.

### 5. Configurar WhatsApp Business API

Esta es la parte más larga (~30 min). Resumen:

1. **Crear Meta Business Account** en [business.facebook.com](https://business.facebook.com).
2. Ir a [developers.facebook.com](https://developers.facebook.com) → My Apps → Create App.
   - Tipo: **Business**.
   - Nómbrala "Force Bandeja Bot".
3. En la app, agrega el producto **WhatsApp**. Te darán automáticamente:
   - Un número de teléfono de prueba (puede mandar/recibir hasta a 5 números verificados sin pagar).
   - Un `Phone number ID` → `WHATSAPP_PHONE_NUMBER_ID`.
   - Un access token temporal de 24h → `WHATSAPP_ACCESS_TOKEN` (para pruebas).
4. **Para producción** (después): generar un access token permanente con un System User.
   Guía oficial: [developers.facebook.com/docs/whatsapp/business-management-api/get-started](https://developers.facebook.com/docs/whatsapp/business-management-api/get-started).
5. **App Secret**: Settings → Basic → App Secret → `WHATSAPP_APP_SECRET`.
6. **Configurar el webhook** (después de tener el deploy en Vercel):
   - WhatsApp → Configuration → Webhook → Edit.
   - Callback URL: `https://TU-DEPLOY.vercel.app/api/whatsapp/webhook`
   - Verify Token: el que pusiste en `WHATSAPP_VERIFY_TOKEN`.
   - Verify and save.
   - Subscribe a `messages`.
7. **Verificar tu propio número** como destinatario de pruebas: WhatsApp → API Setup → To → Add phone number.

### 6. Crear `.env.local`

```bash
cp .env.example .env.local
# y rellenar todos los valores con lo que generaste
```

### 7. Correr en local

```bash
npm run dev
```

Abre [localhost:3000](http://localhost:3000).

---

## Probar el parser sin WhatsApp

Una vez con Anthropic API key:

```bash
curl -X POST http://localhost:3000/api/parse \
  -H "Content-Type: application/json" \
  -d '{"message": "Agrego tu usuario Pablo Fernández, correo pablo@gmail.com"}'
```

Debería devolver algo como:

```json
{
  "intent": "cliente",
  "parsed": {
    "type": "cliente",
    "data": {
      "nombre": "Pablo",
      "apellido": "Fernández",
      "email": "pablo@gmail.com"
    },
    "warnings": []
  }
}
```

Prueba con varios mensajes del catálogo de ejemplos al final del archivo.

---

## Probar el webhook localmente con ngrok

Como el webhook tiene que ser HTTPS público para que Meta lo registre:

```bash
# Instala ngrok si no lo tienes
brew install ngrok

# En una terminal:
npm run dev

# En otra terminal:
ngrok http 3000
```

Usa la URL `https://xxx.ngrok-free.app/api/whatsapp/webhook` como Callback URL en Meta.

---

## Deploy a Vercel

1. Push del repo a GitHub.
2. Ve a [vercel.com/new](https://vercel.com/new) → importa el repo.
3. Variables de entorno: copia las mismas de `.env.local`.
4. Deploy.
5. Actualiza el Callback URL de Meta apuntando al dominio de Vercel.

---

## Estructura del proyecto

```
force-pilates-bandeja/
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── parse/route.ts          # POST /api/parse — endpoint de prueba
│   │   │   └── whatsapp/webhook/       # Webhook de WhatsApp (GET verify + POST messages)
│   │   ├── globals.css                 # Tailwind + tema Force
│   │   ├── layout.tsx
│   │   └── page.tsx                    # Landing temporal
│   └── lib/
│       ├── catalog.ts                  # Single source of truth: paquetes, clases, métodos
│       ├── parser.ts                   # Llamada a Claude API con prompt estructurado
│       ├── types.ts                    # Tipos compartidos
│       ├── utils.ts                    # cn() helper
│       └── supabase/
│           ├── client.ts               # Cliente browser (Realtime)
│           └── server.ts               # Cliente server (auth + service role)
├── supabase/
│   └── schema.sql                      # Schema completo con seed de prueba
├── .env.example
└── tailwind.config.ts                  # Tokens de la marca
```

---

## Mensajes de prueba para el parser

Copia y pega en el endpoint `/api/parse` para ver cómo responde:

| Mensaje | Intent esperado |
|---------|-----------------|
| `Agrego tu usuario Pablo Fernández, correo pablo@gmail.com` | cliente happy path |
| `Agrega a Sofía con email sofia.morales@hotmail.com` | cliente con apellido faltante |
| `Te agrego paquete de 12 clases a Mariana López, pago transferencia` | membresía happy path |
| `Le pongo paquete de 10 clases a Mariana, transferencia` | membresía con paquete inválido |
| `Sesión de prueba para Camila Ortega, pagó efectivo $250` | membresía Sesión Prueba |
| `Te agendo Mat Pilates hoy 6pm para Renata Sada` | reserva happy path |
| `Reserva para Pablo el jueves 8am Reformer Flow` | reserva con clase fuera de catálogo + ambigüedad de cliente |

---

## Próximos pasos pendientes

- [ ] Página `/bandeja` con el feed de pending_actions (migrar `dashboard.html` a componentes)
- [ ] Endpoint `/api/actions/[id]/confirm` que ejecuta en FitTune
- [ ] Sesión de mapeo de FitTune con Computer Use (con Fátima presente)
- [ ] Ejecutor de FitTune (API o Playwright dependiendo del descubrimiento)
- [ ] Auth (login solo Fátima)
- [ ] Push notifications cuando llegue una acción nueva
