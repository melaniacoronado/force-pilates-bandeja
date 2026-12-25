# Full setup

The [README](../README.md) covers the short path — install, fill `.env.local`, run the schema. This is everything else: the external services, deployment, and how to exercise each part without the ones you haven't set up yet.

Each section is independent. The app runs with only Supabase and Gemini configured; WhatsApp, FitTune and QStash light up their own features.

---

## 1. Supabase

1. Create a project at [app.supabase.com](https://app.supabase.com). Any region near your users; this one runs in East US.
2. **SQL Editor → New query** → paste [`supabase/schema.sql`](../supabase/schema.sql) → Run. That creates the tables, the `clients_with_active_package` view, RLS policies and a small set of fake clients.
3. Run each file in [`supabase/migrations/`](../supabase/migrations) in filename order. They are dated, and order matters.
4. **Settings → API**, copy into `.env.local`:
   - `Project URL` → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon public` → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `service_role` → `SUPABASE_SERVICE_ROLE_KEY` — server only, never shipped to the browser

### Access to the panel

Who may enter is a row in `staff_emails`, not an environment variable. The same table backs the RLS policies through `is_staff()`, so the database and the app authorize against one list — and anyone hitting Supabase's REST API directly is held to it too.

```sql
insert into staff_emails (email, nota)
values ('you@example.com', 'owner');
```

Lowercase: `is_staff()` compares against `lower()`.

```bash
SITE_URL=http://localhost:3000
```

Then open `/login`, enter that address and follow the magic link. Addresses outside the list get the same "if that address has access, the link is on its way" response — the form does not reveal who works there.

Two more things in the Supabase dashboard:

- **Authentication → Providers → Email** → turn **Enable signups** off. Accounts are then created from the SQL editor or by invitation, not by whoever finds the project URL.
- **Authentication → URL Configuration** → set **Site URL** to your domain and add `https://your-domain/auth/confirm` to the redirect allowlist, or production links bounce back to localhost.

> Nothing is left open on purpose: an empty `staff_emails`, a missing variable or an unreachable database all deny access rather than granting it.

## 2. Gemini (the parser)

1. [aistudio.google.com/apikey](https://aistudio.google.com/apikey) → **Create API key**.
2. `GOOGLE_AI_API_KEY=AIza…`

The free tier covers this workload comfortably and needs no card on file.

### Testing the parser on its own

`POST /api/parse` runs a message through the parser without touching WhatsApp or the database. Sign in first — the route is behind the session gate like everything else.

```bash
curl -X POST http://localhost:3000/api/parse \
  -H "Content-Type: application/json" \
  -b "$(cat cookies.txt)" \
  -d '{"message": "Agrego tu usuario Pablo Fernández, correo pablo.fernandez@example.com"}'
```

Messages worth trying, and what each one exercises:

| Message | What it tests |
|---|---|
| `Agrego tu usuario Pablo Fernández, correo pablo.fernandez@example.com` | new client, happy path |
| `Agrega a Sofía con email sofia@example.com` | missing surname |
| `Te agrego paquete de 12 clases a Mariana López, pago transferencia` | membership, happy path |
| `Le pongo paquete de 10 clases a Mariana, transferencia` | package not in the catalog → snapped or flagged |
| `Sesión de prueba para Camila Ortega, pagó efectivo $250` | trial session with an explicit price |
| `Te agendo Mat Pilates hoy 6pm para Renata Sada` | reservation with a relative date |
| `Reserva para Pablo el jueves 8am Reformer Flow` | ambiguous client + class name off-catalog |

## 3. WhatsApp Business API

The longest part, around 30 minutes. Skip it unless you need the intake path; `/api/parse` covers parser work without it.

1. Create a Meta Business account at [business.facebook.com](https://business.facebook.com).
2. [developers.facebook.com](https://developers.facebook.com) → **My Apps → Create App** → type **Business**.
3. Add the **WhatsApp** product. You get a test number that can message up to five verified recipients for free, plus:
   - `Phone number ID` → `WHATSAPP_PHONE_NUMBER_ID`
   - a 24-hour access token → `WHATSAPP_ACCESS_TOKEN`
4. **Settings → Basic → App Secret** → `WHATSAPP_APP_SECRET`. The webhook verifies every delivery's HMAC SHA-256 signature against it, so this is required, not optional.
5. Invent `WHATSAPP_VERIFY_TOKEN` — any long random string. Meta echoes it back when registering the webhook.
6. Once deployed: **WhatsApp → Configuration → Webhook → Edit**
   - Callback URL: `https://your-deploy.vercel.app/api/whatsapp/webhook`
   - Verify token: the value above → **Verify and save**
   - Subscribe to `messages`
7. **API Setup → To → Add phone number** to verify your own number as a test recipient.

For production, replace the 24-hour token with a permanent System User token: [Meta's guide](https://developers.facebook.com/docs/whatsapp/business-management-api/get-started).

### Pointing Meta at localhost

The callback has to be public HTTPS:

```bash
ngrok http 3000
```

Use `https://xxx.ngrok-free.app/api/whatsapp/webhook` as the callback URL. The webhook path is public by design — it authenticates with the signature, not a session — so it works without logging in.

## 4. FitTune executor

Without a FitTune account, keep demo mode on and skip this section and [section 6](#6-scheduled-sync). The FitTune step is simulated; everything else is real.

```bash
NEXT_PUBLIC_DEMO_MODE=true
```

It is resolved at build time, so changing it in Vercel needs a redeploy. To drive a real account, set it to `false` and add:

```bash
FITUNE_EMAIL=staff@your-studio.com
FITUNE_PASSWORD=…
```

FitTune sits behind Cloudflare Turnstile, which blocks plain headless Chromium. Two things make the executor work:

- **Persisted session.** Playwright's `storageState` is stored in Postgres (`fitune_sessions`) and reused, so a login is rare rather than per-action. Capture one locally with:

  ```bash
  npm run fitune:capture
  ```

- **Remote browser runtime in production.** Vercel's egress is challenged; a remote runtime's is not. Set `STEEL_API_KEY` ([app.steel.dev](https://app.steel.dev) → Settings → API Keys). Without it, the executor runs locally with bundled Chromium, which is fine for development.

When a session expires mid-action, the action is parked as `fitune_pending`, admins get a push notification, and the card offers **Retry** once a fresh session exists. [`fitune-map.md`](../fitune-map.md) documents the flows, selectors and side effects the executor relies on.

## 5. Web push

```bash
npx web-push generate-vapid-keys
```

```bash
VAPID_PUBLIC_KEY=B…
VAPID_PRIVATE_KEY=…
VAPID_SUBJECT=mailto:you@example.com
NEXT_PUBLIC_VAPID_PUBLIC_KEY=B…   # same public key, needed in the browser
```

`VAPID_SUBJECT` is the contact a push service uses if deliveries misbehave. All three are required — the app refuses to send rather than fall back to someone's address.

iOS only allows web push for installed PWAs: open the site in Safari, **Share → Add to Home Screen**, then allow notifications from inside the installed app.

## 6. Scheduled sync

The sync pulls FitTune's CSV reports back into Postgres. It runs as self-chaining steps, one per invocation, so no single function has to outlive a serverless timeout.

```bash
QSTASH_TOKEN=…                                  # console.upstash.com/qstash
QSTASH_URL=https://qstash.upstash.io
SYNC_BASE_URL=https://your-app.vercel.app       # no trailing slash
SYNC_SECRET=a_long_random_string                # protects /tick and /scheduled
CRON_SECRET=another_random_string               # Vercel's daily safety-net cron
```

Register the recurring schedule:

```bash
npm run sync:schedule
```

`SYNC_BASE_URL` has to be the real public origin — the steps call themselves through it, and QStash delivers there. Both secrets are compared in constant time and fail closed when unset.

Optional tuning (sensible defaults, uncomment to change):

```bash
# FITUNE_BOOKINGS_PAST_DAYS=45
# FITUNE_BOOKINGS_RANGE_DAYS=14
# FITUNE_SYNC_RANGE=30 días anteriores
```

## 7. Deploying

1. Push to GitHub and import the repo at [vercel.com/new](https://vercel.com/new).
2. Add every variable from `.env.local`, with `SITE_URL` and `SYNC_BASE_URL` set to the real domain.
3. Deploy.
4. Update Meta's callback URL, Supabase's Site URL and redirect allowlist, and run `npm run sync:schedule` against the deployed origin.

Playwright needs the serverless-friendly Chromium build, which is why `@sparticuz/chromium` and `playwright-core` are dependencies and `playwright` is a dev dependency. `next.config.mjs` keeps them out of the client bundle; the executor is imported dynamically so the build never tries to analyze a native binary.
