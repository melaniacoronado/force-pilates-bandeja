-- ============================================================================
-- FORCE PILATES STUDIO — Schema de bandeja de acciones
-- Pega este archivo en Supabase → SQL Editor → Run
-- ============================================================================

-- Extensión para UUIDs
create extension if not exists "uuid-ossp";

-- ============================================================================
-- ENUMS
-- ============================================================================

create type action_type as enum ('cliente', 'membresia', 'reserva');
create type action_status as enum ('pending', 'confirmed', 'discarded', 'error');
create type channel_type as enum ('whatsapp', 'instagram');
create type payment_method as enum ('Transferencia', 'Efectivo');
create type package_type as enum (
  'Sesión Prueba',
  '1 Sesión',
  '4 Sesiones',
  '8 Sesiones',
  '12 Sesiones',
  '16 Sesiones',
  'Ilimitado'
);

-- ============================================================================
-- TABLA: clients (espejo local, se sincroniza con FitTune)
-- ============================================================================

create table clients (
  id uuid primary key default uuid_generate_v4(),
  nombre text not null,
  apellido text not null,
  email text not null unique,
  fitune_id text unique, -- ID en FitTune cuando se sincroniza
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index idx_clients_email on clients (lower(email));
create index idx_clients_full_name on clients (lower(nombre || ' ' || apellido));

-- ============================================================================
-- TABLA: memberships (paquetes activos por cliente)
-- ============================================================================

create table memberships (
  id uuid primary key default uuid_generate_v4(),
  client_id uuid not null references clients(id) on delete cascade,
  paquete package_type not null,
  precio numeric(10,2) not null,
  metodo_pago payment_method not null,
  sesiones_totales int, -- null para Ilimitado
  sesiones_usadas int default 0,
  fecha_inicio date not null default current_date,
  fecha_fin date not null default (current_date + interval '30 days'),
  fitune_id text,
  created_at timestamptz default now()
);

create index idx_memberships_client on memberships (client_id);
create index idx_memberships_fecha_fin on memberships (fecha_fin desc);

-- ============================================================================
-- TABLA: pending_actions (la bandeja)
-- ============================================================================

create table pending_actions (
  id uuid primary key default uuid_generate_v4(),
  type action_type not null,
  channel channel_type not null,
  raw_message text not null,
  parsed_data jsonb not null default '{}',
  warnings jsonb not null default '[]',
  status action_status not null default 'pending',
  -- Timestamps
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  confirmed_at timestamptz,
  -- Resultado de FitTune (lo que devolvió el executor)
  fitune_response jsonb,
  fitune_error text,
  -- Quien confirmó (cuando agregamos auth)
  confirmed_by uuid,
  -- ID del mensaje de WhatsApp (para idempotencia ante retries de Meta).
  -- UNIQUE constraint completa (no partial index) para que ON CONFLICT funcione.
  -- Postgres permite múltiples NULL en UNIQUE por default.
  whatsapp_message_id text unique
);

create index idx_pending_status on pending_actions (status, created_at desc);
create index idx_pending_type on pending_actions (type, status);

-- Trigger para updated_at
create or replace function set_updated_at() returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

create trigger trg_pending_updated_at
  before update on pending_actions
  for each row execute function set_updated_at();

create trigger trg_clients_updated_at
  before update on clients
  for each row execute function set_updated_at();

-- ============================================================================
-- VISTA: helper para saber si un cliente tiene paquete activo
-- ============================================================================

create or replace view clients_with_active_package as
select
  c.*,
  m.id as membership_id,
  m.paquete as paquete_activo,
  case
    when m.paquete = 'Ilimitado' then null
    else m.sesiones_totales - m.sesiones_usadas
  end as sesiones_restantes,
  m.fecha_fin as paquete_vence
from clients c
left join lateral (
  select * from memberships
  where client_id = c.id
    and fecha_fin >= current_date
    and (paquete = 'Ilimitado' or sesiones_usadas < sesiones_totales)
  order by fecha_fin desc
  limit 1
) m on true;

-- ============================================================================
-- REALTIME (para que el frontend reciba inserts en vivo)
-- ============================================================================

alter publication supabase_realtime add table pending_actions;

-- ============================================================================
-- ROW LEVEL SECURITY (auth simple para Fátima como única usuaria)
-- ============================================================================

alter table clients enable row level security;
alter table memberships enable row level security;
alter table pending_actions enable row level security;

-- Política: cualquier usuario autenticado puede leer/escribir todo.
-- Cuando agreguemos roles diferenciados, se restringe.
create policy "authenticated_full_access" on clients
  for all to authenticated using (true) with check (true);

create policy "authenticated_full_access" on memberships
  for all to authenticated using (true) with check (true);

create policy "authenticated_full_access" on pending_actions
  for all to authenticated using (true) with check (true);

-- DEV: permite que el browser sin login (anon) reciba eventos de Realtime
-- en pending_actions. Restringir cuando entre auth real para Fátima.
create policy "anon_read_pending" on pending_actions
  for select to anon using (true);

-- El service role (usado por el webhook) bypassa RLS automáticamente.

-- ============================================================================
-- SEED: clientes de prueba para desarrollo
-- ============================================================================

insert into clients (nombre, apellido, email) values
  ('Mariana', 'López', 'mariana.lopez@example.com'),
  ('Pablo', 'Fernández', 'pablo.fernandez@example.com'),
  ('Pablo', 'Treviño', 'pablo.trevino@example.com'),
  ('Pablo', 'Sada Garza', 'pablo.sada@example.com'),
  ('Renata', 'Sada', 'renata@example.com'),
  ('Camila', 'Ortega', 'camila.ortega@example.com'),
  ('Lucía', 'Reyes', 'lucia.reyes@example.com')
on conflict (email) do nothing;

-- Renata con paquete activo
insert into memberships (client_id, paquete, precio, metodo_pago, sesiones_totales, sesiones_usadas)
select id, '12 Sesiones'::package_type, 4800, 'Transferencia'::payment_method, 12, 7
from clients where email = 'renata@example.com';

-- Pablo Fernández con paquete activo
insert into memberships (client_id, paquete, precio, metodo_pago, sesiones_totales, sesiones_usadas)
select id, '12 Sesiones'::package_type, 4800, 'Transferencia'::payment_method, 12, 7
from clients where email = 'pablo.fernandez@example.com';

-- Pablo Sada con Ilimitado
insert into memberships (client_id, paquete, precio, metodo_pago, sesiones_totales)
select id, 'Ilimitado'::package_type, 8500, 'Transferencia'::payment_method, null
from clients where email = 'pablo.sada@example.com';
