-- ============================================================================
-- 20260613_class_coaches.sql
-- Coach por horario de clase en /agenda.
--
-- Motivación (pedido de Mel 2026-06-13): poder ver QUIÉN da cada clase. Ese dato
-- NO viene de FitTune, así que vive solo en la app y debe ser editable desde la
-- UI sin redeploy.
--
-- Decisiones de Mel:
--   • Granularidad: por HORARIO (cada slot fecha+hora puede tener su propia coach).
--   • Cambia por DÍA: la asignación es por fecha concreta (no una plantilla
--     semanal fija), así que la clave es (fecha, hora) — cada día de la agenda se
--     asigna por separado.
--   • Captura: lista de coaches (dropdown), no texto libre → tabla `coaches`.
--
-- `coaches`      = roster editable (agregar / renombrar / archivar).
-- `slot_coaches` = qué coach da el slot (fecha, hora). Upsert por (fecha, hora);
--                   borrar la fila = "sin coach". ON DELETE SET NULL para que
--                   archivar/borrar una coach no rompa el histórico de slots.
--
-- Pegar en Supabase → SQL Editor → Run.
-- ============================================================================

create extension if not exists "uuid-ossp";

-- ── 1. Roster de coaches ─────────────────────────────────────────────────────
create table if not exists coaches (
  id         uuid primary key default uuid_generate_v4(),
  nombre     text not null,
  -- false = archivada: se oculta del dropdown pero se conserva en el histórico.
  activo     boolean not null default true,
  created_at timestamptz not null default now()
);

-- Nombre único (case-insensitive) entre las activas — evita "Ana" / "ana".
create unique index if not exists uq_coaches_nombre_activo
  on coaches (lower(nombre))
  where activo;

comment on table coaches is
  'Roster de coaches de Force. Dato propio de la app (no viene de FitTune). Editable desde /agenda.';

-- ── 2. Asignación de coach por slot (fecha + hora) ──────────────────────────
create table if not exists slot_coaches (
  id         uuid primary key default uuid_generate_v4(),
  fecha      date not null,
  hora       text not null,                         -- "HH:mm", igual que reservations.hora
  coach_id   uuid references coaches(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (fecha, hora)
);

create index if not exists idx_slot_coaches_fecha
  on slot_coaches (fecha);

comment on table slot_coaches is
  'Coach asignada a cada horario de clase (fecha+hora). Upsert por (fecha,hora); fila ausente = sin coach.';

-- ── 3. RLS ───────────────────────────────────────────────────────────────────
-- El service role (server actions de /agenda) bypassa RLS y hace las escrituras.
-- El browser anon solo necesita LEER (la agenda es pública hoy).
alter table coaches      enable row level security;
alter table slot_coaches enable row level security;

do $$ begin
  create policy "anon_read_coaches" on coaches
    for select to anon using (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "authenticated_read_coaches" on coaches
    for select to authenticated using (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "anon_read_slot_coaches" on slot_coaches
    for select to anon using (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "authenticated_read_slot_coaches" on slot_coaches
    for select to authenticated using (true);
exception when duplicate_object then null; end $$;

-- ── 4. Seed del roster inicial (Mel, 2026-06-13) ────────────────────────────
-- Idempotente: NO usamos ON CONFLICT porque el índice de unicidad es PARCIAL
-- (where activo) y eso no sirve como conflict target. Insertamos solo las que
-- no existan ya como activas.
insert into coaches (nombre)
select x.nombre
from (values ('Alexa'), ('Luz'), ('Nallely'), ('Fátima')) as x(nombre)
where not exists (
  select 1 from coaches c
  where lower(c.nombre) = lower(x.nombre) and c.activo
);
