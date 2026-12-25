# Force Pilates — Action Inbox

**A WhatsApp message becomes a booking in the studio's management platform with one tap.**

Built for [Force Pilates Studio](https://www.instagram.com/forcepilatesstudio/) (Monterrey, MX). Clients booked by sending DMs. The studio ran on FitTune, which has no public API. This closed the gap: the owner forwarded a message, an LLM turned it into a typed action, and a headless browser completed it in FitTune.

> **Status: demo.** It went live in May 2026 with the studio's real client base. The studio's FitTune account has since been closed, so the app now runs in [demo mode](#demo-mode): intake, parsing, the inbox and the database are real, and only the FitTune step is simulated. The Playwright executor is still in the repo.

[![CI](https://github.com/melaniacoronado/force-pilates-bandeja/actions/workflows/ci.yml/badge.svg)](https://github.com/melaniacoronado/force-pilates-bandeja/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-14-black?logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20RLS-3ecf8e?logo=supabase&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

---

## The problem

Clients at Force book, buy class packages and sign up as new members over WhatsApp and Instagram DMs. Every one of those conversations ended the same way: the studio manager opened FitTune in a browser, found the client, picked the right package, typed the payment method, located the class and registered the booking by hand.

A handful of taps on a phone had become several minutes of data entry each, dozens of times a week — and a typo in a client's remaining sessions is a conversation with a paying customer later.

FitTune has no public API, no webhooks and no bulk import. Anything automated has to go through the same admin UI a person uses.

## What it does

The owner forwards the client's message to a WhatsApp number. Seconds later it shows up in the inbox as a card with the fields already filled in, waiting for a yes.

Three action types, inferred from plain Spanish:

| Message (as written) | Becomes |
|---|---|
| *"agrego tu usuario Ana López, correo ana@…"* | **New client** in FitTune |
| *"te agrego paquete de 8 clases, pago con transferencia"* | **Membership** assigned, sessions credited |
| *"te agendo el martes 7am Reformer"* | **Class reservation** registered |

A fourth, **combo**, chains them: a brand-new client who pays for a package and books her first class arrives as a single card and runs as one flow.

Nothing is written to FitTune until a human taps confirm. The LLM proposes; the manager decides.

## Architecture

![Architecture](./docs/architecture.svg)

The interesting constraint is at both ends: input is unstructured human Spanish, and output is a browser UI that was never meant to be automated. Everything in between is designed so a failure at either end is recoverable instead of silent.

### How a message travels

1. **Intake** — Meta delivers the forwarded message to `/api/whatsapp/webhook`, which verifies the HMAC SHA-256 signature and dedupes on `whatsapp_message_id`. Meta retries aggressively on slow responses; without that key, one message created three cards.
2. **Parse** — Gemini receives the message plus the studio's own catalog (packages, class types, payment methods, prices) injected into the prompt as the source of truth, and returns JSON. Freeform model output is then re-validated against that same catalog in TypeScript, so a hallucinated package name can't reach the database.
3. **Queue** — the typed action lands in `pending_actions`. Postgres is the queue; status is the state machine.
4. **Review** — the manager's phone has the app installed as a PWA. Supabase Realtime pushes the new card; web push notifies her when the app is closed.
5. **Execute** — on confirm, a Server Action applies the change locally, then drives FitTune with Playwright: log in from a persisted session, navigate, fill, submit, verify.
6. **Reconcile** — a scheduled sync pulls FitTune's own CSV reports back into Postgres, so the app's view of clients, memberships, reservations and remaining credits stays true even when someone edits FitTune directly.

## Engineering notes

The problems worth writing down, and what they were traded for.

### Serverless timeouts vs. a 4-step sync

The full FitTune sync — clients, memberships, reservations, credits — takes minutes. Vercel functions cap out long before that (10s on Hobby, 60s configured here), and raising the cap only moves the cliff.

Instead of one long job, each invocation does **one step** and re-queues itself through QStash. `sync_jobs` holds the cursor, so progress survives a cold start, a timeout or a redeploy, and the UI reads the same row to draw its progress bar. A cron sweeps jobs stuck in `running` for more than three minutes.

### Cloudflare in front of the thing being automated

FitTune sits behind Cloudflare Turnstile, which blocks a plain headless Chromium on sight. The executor persists Playwright's `storageState` in Postgres and reuses that authenticated context, so logging in is rare instead of per-action, and runs on a remote browser runtime in production whose residential egress isn't challenged.

Sessions still die. When one does, the action is parked as `fitune_pending` rather than failed, admins get a push alert, and the card grows a **Retry** button for after the session is regenerated. Nothing is lost on a bad afternoon.

### Trusting an LLM exactly as far as it earns

The parser's output is typed, but typed isn't valid. Package names snap to the catalog, hours snap to the real class schedule, weekday names resolve against the studio's timetable in `America/Mexico_City`, and prices fall back to the current price list when a message omits them. Anything that still doesn't resolve is shown to the manager as a field to fix, not guessed.

### Client matching that stopped being useless

Searching "Ana" with an OR-ilike returned thirty rows: Mariana, Susana, every `ana` inside an email. Matching now scores per token — exact name or surname beats a prefix, which beats an email prefix, which beats a substring — and the card shows the few that actually rank.

### Access control

The admin pages read through Supabase with the signed-in user's session, so Postgres RLS is the gate. `service_role` never reaches the browser; it stays in the webhook, the sync cron and the FitTune executor, each behind either a session check or its own shared secret, compared in constant time.

Authorization lives in the database rather than in the app, because the app isn't the only door to the data. Supabase's anon key ships in the browser bundle by design, and a project accepts signups from any address unless told otherwise — so a check that only exists in Next.js leaves `/rest/v1/clients` wide open to anyone willing to register and call the API directly.

So the staff list is a table, and every RLS policy asks the same question through a `SECURITY DEFINER` function with a pinned `search_path`. Postgres and the app authorize against one list, and a view that would otherwise bypass RLS entirely runs as `security_invoker`. Every check fails closed: a missing row, a missing variable or an unreachable database denies access instead of granting it.

### Demo mode

An automation outlives the account it automates. `NEXT_PUBLIC_DEMO_MODE=true` swaps the FitTune step for a simulated one with the same contract, so confirm, combo progress and push notifications run through the same code as before.

- The switch sits inside the executor's three actions, so nothing upstream knows the difference. Class times are still validated against the schedule first; a bad one is rejected in demo too.
- The function that opens the browser refuses to run in demo mode. A code path that forgets to check stops there instead of reaching FitTune.
- The UI says so: a banner on the inbox, clients and schedule screens, "simulated" in the confirmation, and `{"simulated": true}` stored on the action. The sync button is hidden and scheduled runs are skipped.

## Stack

| | |
|---|---|
| **App** | Next.js 14 (App Router, Server Actions, RSC) · TypeScript strict · Tailwind · shadcn/ui |
| **Data** | Supabase — Postgres, Row Level Security, Realtime |
| **Parsing** | Google Gemini |
| **Automation** | Playwright on a remote Chromium runtime |
| **Jobs** | QStash — scheduling and self-chaining steps |
| **Mobile** | PWA (installable, standalone) · Web Push (VAPID) |
| **Hosting** | Vercel |

## Running it locally

Requires Node 20+, a Supabase project and a Google AI Studio key. WhatsApp credentials are only needed for the intake path. `.env.example` turns demo mode on, so no FitTune account is needed.

```bash
npm install
cp .env.example .env.local   # fill in the values
npm run dev
```

Then, in the Supabase SQL editor, run [`supabase/schema.sql`](./supabase/schema.sql) followed by the files in [`supabase/migrations/`](./supabase/migrations) in filename order. The schema ships with a small set of fake clients so the inbox has something to render.

Add yourself to the staff list, then open `/login` and request a magic link:

```sql
insert into staff_emails (email) values ('you@example.com');
```

To fill the inbox, client list and schedule with invented data dated from today:

```bash
npm run seed:demo
```

It replaces what is there, so it checks first: it refuses to run outside demo mode, or if any client, reservation or message holds an email that isn't `@example.com`.

Full setup — WhatsApp Business API, VAPID keys, QStash, deployment — is in [`docs/setup.md`](./docs/setup.md).

## Project layout

```
src/
├── app/
│   ├── bandeja/          # the inbox — cards, confirm, retry
│   ├── clientes/         # client list and detail
│   ├── agenda/           # schedule and coach assignment
│   ├── login/            # magic-link access
│   └── api/
│       ├── whatsapp/     # signed webhook
│       ├── sync/         # tick · scheduled · cron
│       └── push/         # web push subscriptions
├── lib/
│   ├── parser.ts         # Gemini prompt + validation
│   ├── catalog.ts        # packages, classes, prices — single source of truth
│   ├── demo.ts           # demo mode switch + simulated FitTune step
│   ├── fitune/           # Playwright executor + the four syncs
│   ├── auth/             # allowlist, session guards, secret comparison
│   └── supabase/         # browser · server · middleware clients
└── middleware.ts         # session refresh + route protection

supabase/
├── schema.sql            # tables, views, RLS, demo seed
└── migrations/           # ordered, dated
```

[`fitune-map.md`](./fitune-map.md) documents FitTune's actual flows — URLs, selectors, side effects, the business rules the UI enforces silently. It is the reference the executor is written against.

## Status and limits

Honest about what this is: a tool for one studio, not a product.

- **No live FitTune account.** The executor and the syncs can't be exercised end to end anymore; what runs today is demo mode.
- **Single tenant.** The catalog, class schedule and price list are Force's, in `catalog.ts`.
- **Spanish only**, which is what the clients write in.
- **Coupled to FitTune's DOM.** A redesign on their side breaks the executor. Selectors are centralized and failures are visible rather than silent, which is the mitigation available without an API.
- **No automated tests.** The highest-value coverage would be the parser — fixed messages in, typed actions out — and it is the next thing on the list.

[`docs/resilience-roadmap.md`](./docs/resilience-roadmap.md) (Spanish) tracks the remaining hardening work, written while the executor was still new and failing in interesting ways.

## License

MIT — see [LICENSE](./LICENSE).
