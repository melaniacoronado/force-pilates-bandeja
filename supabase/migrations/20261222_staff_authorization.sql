-- ============================================================================
-- AUTORIZACIÓN EN LA BASE DE DATOS  ·  2026-12-22
-- ============================================================================
-- La migración anterior (20261222_require_auth.sql) quitó el acceso anónimo,
-- pero dejó las políticas como `to authenticated using (true)`: cualquier
-- usuario autenticado del proyecto podía leerlo todo.
--
-- Eso seguía siendo un agujero, porque la app de Next.js no es la única puerta
-- a estos datos. La anon key viaja en el bundle del browser (es pública por
-- diseño) y un proyecto de Supabase acepta registros de cualquier correo, así
-- que alguien podía:
--
--   1. registrarse contra /auth/v1/signup con su propio correo,
--   2. pegarle directo a /rest/v1/clients con ese token,
--
-- y la lista ALLOWED_EMAILS no se enteraba: vive en el servidor de Next.js, y
-- esa ruta nunca pasa por ahí.
--
-- La autorización se mueve aquí, donde están los datos. Postgres decide quién
-- es staff; la app solo lee la misma lista para no mandar magic links a
-- desconocidos.
-- ============================================================================

begin;

-- ─── Quién es staff ─────────────────────────────────────────────────────────

create table if not exists staff_emails (
  email      text primary key,
  nota       text,
  created_at timestamptz not null default now()
);

alter table staff_emails enable row level security;

-- Sin políticas: ni anon ni authenticated la tocan. La lista de quién tiene
-- acceso no se lee ni se edita con la anon key — solo desde el SQL editor o
-- con el service_role. Si se pudiera escribir desde el cliente, cualquiera se
-- daría de alta a sí mismo.

comment on table staff_emails is
  'Correos con acceso al panel. Fuente de verdad de la autorización: la usan '
  'las políticas RLS vía is_staff() y el login de la app. Se edita desde el '
  'SQL editor de Supabase.';

-- ─── is_staff() ─────────────────────────────────────────────────────────────

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
-- search_path fijo y vacío: sin esto, quien pudiera crear una tabla en un
-- esquema que esté antes en el search_path podría suplantar staff_emails y la
-- función —que corre con permisos del dueño— leería la suya.
set search_path = ''
as $$
  select exists (
    select 1
    from public.staff_emails s
    where s.email = lower(nullif(current_setting('request.jwt.claims', true)::json->>'email', ''))
  );
$$;

revoke all on function public.is_staff() from public;
grant execute on function public.is_staff() to authenticated;

comment on function public.is_staff() is
  'true si el correo del JWT está en staff_emails. SECURITY DEFINER porque '
  'staff_emails no es legible para authenticated.';

-- ─── Políticas ──────────────────────────────────────────────────────────────
-- `using (true)` → `using (public.is_staff())` en todo lo que contiene datos
-- del estudio.

do $$
declare
  t text;
begin
  foreach t in array array[
    'clients', 'memberships', 'pending_actions',
    'reservations', 'sync_runs', 'sync_jobs',
    'coaches', 'slot_coaches'
  ] loop
    -- Se eliminan las políticas de la etapa anterior, con todos los nombres
    -- que llegaron a usarse.
    execute format('drop policy if exists "authenticated_full_access" on %I', t);
    execute format('drop policy if exists "authenticated_read_%s" on %I', t, t);

    execute format(
      'create policy "staff_full_access" on %I for all to authenticated '
      'using (public.is_staff()) with check (public.is_staff())', t
    );
  end loop;
end $$;

-- ─── La view ────────────────────────────────────────────────────────────────
-- clients_with_active_package se creó con el rol dueño del esquema. Por default
-- una view corre con los permisos de quien la creó, no de quien la consulta —
-- así que leerla saltaba el RLS de la tabla clients que hay debajo.
--
-- security_invoker la hace evaluar las políticas de quien consulta. Requiere
-- Postgres 15+; Supabase lo cumple desde hace tiempo, pero se comprueba para
-- que la migración no truene en una instancia vieja.

do $$
begin
  if current_setting('server_version_num')::int >= 150000 then
    execute 'alter view clients_with_active_package set (security_invoker = true)';
  else
    raise warning
      'Postgres < 15: clients_with_active_package se queda con security_definer. '
      'Revisa los grants de esa view a mano.';
  end if;
end $$;

revoke all on clients_with_active_package from anon;

-- OJO: cualquier migración futura que haga `create or replace view` sobre
-- clients_with_active_package tiene que repetir estas dos líneas — un replace
-- se lleva por delante tanto security_invoker como los grants.

commit;

-- ============================================================================
-- DESPUÉS DE CORRER ESTO
-- ============================================================================
-- 1) Date de alta, o te quedas fuera de tu propio panel:
--
--      insert into staff_emails (email, nota)
--      values ('tu@correo.com', 'dueña'), ('staff@tu-estudio.com', 'recepción');
--
--    (en minúsculas — is_staff() compara contra lower())
--
-- 2) Authentication → Providers → Email → desactiva "Enable signups" en el
--    dashboard de Supabase. Con esto ya nadie se crea una cuenta solo; aquí
--    las cuentas se crean desde el SQL editor o invitándolas.
-- ============================================================================
