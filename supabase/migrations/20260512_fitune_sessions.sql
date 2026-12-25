-- Tabla para guardar el storageState de Playwright (cookies + localStorage)
-- capturado manualmente desde una IP residencial, para que Vercel arranque ya logueado
-- en admin.fitune.io y evite el challenge de Cloudflare Turnstile.
--
-- Una sola row (id = 1) que se hace UPSERT cada vez que se re-captura.

create table if not exists public.fitune_sessions (
  id          int         primary key default 1,
  state       jsonb       not null,
  captured_at timestamptz not null default now(),
  notes       text,
  constraint  single_row check (id = 1)
);

-- Solo service role puede leer/escribir esto. No es información que el browser deba ver.
alter table public.fitune_sessions enable row level security;

-- Sin policies para `anon` o `authenticated` → solo service_role tiene acceso.
-- (service_role bypasses RLS por default.)

comment on table public.fitune_sessions is
  'Storage state de Playwright para sesión de FitTune. Capturado manualmente desde scripts/fitune-capture-session.ts cuando expira.';
