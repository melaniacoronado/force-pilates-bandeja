-- ============================================================================
-- REQUIRE AUTH  ·  2026-12-22
-- ============================================================================
-- Durante el desarrollo, el browser leía las tablas con la anon key (sin login)
-- para que Realtime funcionara antes de que existiera la pantalla de acceso.
-- Eso dejaba la base legible por cualquiera que tuviera la anon key — que es
-- pública por diseño, va en el bundle del cliente.
--
-- Ahora que /login existe y el middleware protege las rutas, se eliminan todas
-- las políticas `anon_*`: el browser llega autenticado y las políticas
-- `authenticated_*` que ya existían se encargan del resto.
--
-- El service_role sigue saltándose RLS, pero solo se usa en el servidor
-- (webhook de WhatsApp, cron de sync y ejecutor de FitTune), nunca en el browser.
-- ============================================================================

begin;

drop policy if exists "anon_read_pending"      on pending_actions;
drop policy if exists "anon_read_sync_runs"    on sync_runs;
drop policy if exists "anon_read_reservations" on reservations;
drop policy if exists "anon_read_sync_jobs"    on sync_jobs;
drop policy if exists "anon_read_coaches"      on coaches;
drop policy if exists "anon_read_slot_coaches" on slot_coaches;

-- Las tablas creadas después del schema inicial solo tenían política de lectura
-- para `authenticated`. La bandeja necesita escribir en reservations y sync_jobs
-- (marcar una reserva como procesada, cancelar un job), así que se les da el
-- mismo acceso completo que ya tienen clients / memberships / pending_actions.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename = 'reservations' and policyname = 'authenticated_full_access'
  ) then
    create policy "authenticated_full_access" on reservations
      for all to authenticated using (true) with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where tablename = 'sync_jobs' and policyname = 'authenticated_full_access'
  ) then
    create policy "authenticated_full_access" on sync_jobs
      for all to authenticated using (true) with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where tablename = 'coaches' and policyname = 'authenticated_full_access'
  ) then
    create policy "authenticated_full_access" on coaches
      for all to authenticated using (true) with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where tablename = 'slot_coaches' and policyname = 'authenticated_full_access'
  ) then
    create policy "authenticated_full_access" on slot_coaches
      for all to authenticated using (true) with check (true);
  end if;
end $$;

-- fitune_sessions guarda el storageState de Playwright (cookies de sesión de
-- FitTune). Solo el servidor debe tocarla, así que se queda con RLS activo y
-- sin ninguna política: nadie pasa salvo el service_role.
--
-- push_subscriptions, igual: las suscripciones se registran desde el endpoint
-- /api/push/subscribe, que corre en el servidor.

commit;
