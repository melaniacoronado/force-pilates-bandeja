-- ============================================================================
-- 20260610_sync_reservations.sql
-- Sync inverso de RESERVAS (FitTune → app), 3ª dirección.
--
-- Alimenta la nueva vista /agenda (calendario de clases). Los datos vienen del
-- reporte de FitTune "Reservas de clases" (admin.fitune.io/admin/app/bookings),
-- un dashboard de Metabase embebido — mismo mecanismo que contactos.
--
-- Decisiones (con Mel, 2026-06-10):
--  - Tabla NUEVA y propia (no pending_actions): la bandeja escribe sus reservas
--    en pending_actions; ÉSTA refleja TODAS las reservas reales de FitTune
--    (Wellhub, Totalpass, Webapp, etc.). Son fuentes distintas.
--  - Dedup por `fitune_booking_id` ("ID de reserva", ej "ICSAMJ") — único por
--    reserva, mucho más limpio que cliente+fecha+hora.
--  - Match de cliente por correo (el CSV trae email) → fallback nombre. Nullable:
--    una reserva existe aunque el cliente no esté localmente.
--  - Guardamos TODOS los estados (Reservado/Cancelado); el conteo de "lleno" en
--    la UI excluye los Cancelado. Así el historial queda completo.
-- ============================================================================

create extension if not exists "uuid-ossp";

-- ── 1. Nuevo valor en el enum sync_kind ─────────────────────────────────────
-- La bitácora sync_runs.kind ahora distingue 'clients' / 'memberships' /
-- 'reservations'. (ALTER TYPE ... ADD VALUE no se puede usar en la misma tx que
-- lo consume, pero acá solo lo agrega — corre OK por sí solo.)
ALTER TYPE sync_kind ADD VALUE IF NOT EXISTS 'reservations';

-- ── 2. Tabla reservations ───────────────────────────────────────────────────
create table if not exists reservations (
  id                uuid primary key default uuid_generate_v4(),
  -- "ID de reserva" del CSV (ej "ICSAMJ"). Único → llave de dedup/upsert.
  fitune_booking_id text unique,
  -- Cliente local matcheado por correo→nombre. Nullable (la reserva existe
  -- aunque el cliente no esté en la BD local).
  client_id         uuid references clients(id) on delete set null,
  -- "Contacto" del CSV — siempre presente, se muestra en la lista de nombres.
  cliente_nombre    text not null,
  correo            text,
  -- "Fecha de la clase" → YYYY-MM-DD. "Hora de clase" normalizada a "HH:mm".
  fecha             date not null,
  hora              text not null,
  -- Clase derivada de WEEKLY_SCHEDULE por día de la semana (canónica). Guardamos
  -- también el nombre crudo de FitTune por si sirve para diagnóstico.
  clase             text,
  clase_raw         text,
  -- "Estado" (Reservado/Cancelado), "Asistencia" (Pendiente/Asistió/Cancelado),
  -- "Origen de reserva" (Wellhub/Totalpass/Webapp).
  estado            text,
  asistencia        text,
  origen            text,
  espacios          int default 1,
  -- Marca de cuándo lo tocó el sync (siempre, ya que la tabla es 100% synced).
  synced_at         timestamptz default now(),
  created_at        timestamptz default now()
);

create index if not exists idx_reservations_fecha on reservations (fecha, hora);
create index if not exists idx_reservations_client on reservations (client_id);

comment on table reservations is
  'Espejo local de las reservas de clases de FitTune (reporte bookings de Metabase). Alimenta /agenda. 100% synced — la bandeja NO escribe aquí.';
comment on column reservations.fitune_booking_id is
  'ID de reserva de FitTune ("ID de reserva", ej ICSAMJ). Único → llave de upsert.';

-- ── 3. RLS ──────────────────────────────────────────────────────────────────
alter table reservations enable row level security;

-- El service role (server actions / página /agenda) bypassa RLS. Dejamos lectura
-- anon por consistencia con el resto (la UI hoy es pública).
do $$ begin
  create policy "anon_read_reservations" on reservations
    for select to anon using (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "authenticated_full_access" on reservations
    for all to authenticated using (true) with check (true);
exception when duplicate_object then null; end $$;
