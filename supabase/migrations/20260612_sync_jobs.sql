-- ============================================================================
-- 20260612_sync_jobs.sql
-- Job de sincronización para correr el sync EN EL SERVIDOR (no client-driven).
--
-- Motivación (pedido de Mel 2026-06-12): hoy el sync lo orquesta el navegador,
-- así que si Fátima cierra o manda la app a segundo plano, se corta. Con un job
-- en BD + un endpoint que se auto-encadena (/api/sync/tick), el proceso avanza
-- solo aunque la app esté cerrada.
--
-- El botón solo CREA el job (status='running', step='clients') y dispara el 1er
-- tick. Cada tick hace UN paso (clientes→membresías→reservas→créditos en lotes)
-- y, si falta, se llama a sí mismo. El front lee este row para pintar la barra.
-- ============================================================================

create extension if not exists "uuid-ossp";

create table if not exists sync_jobs (
  id            uuid primary key default uuid_generate_v4(),
  -- running | done | error
  status        text not null default 'running',
  -- clients | memberships | reservations | credits | done
  step          text not null default 'clients',
  -- marca de ronda para el filtro de créditos (server time); se fija al entrar a 'credits'.
  round_since   timestamptz,
  -- pendientes de créditos tras el 1er lote (denominador de la barra 40→96%).
  credits_r0    int,
  -- cuántos ticks de créditos van (guard anti-bucle infinito).
  credits_ticks int not null default 0,
  -- 0..100 para la barra de progreso.
  progress      int not null default 0,
  -- etiqueta de la fase actual para la barra.
  phase         text,
  -- acumulado por parte: { clientes:{ok,inserted,updated,newNames,error}, membresias:..., reservas:..., creditos:... }
  result        jsonb not null default '{}'::jsonb,
  error         text,
  trigger       text not null default 'manual',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Para encontrar rápido el job activo / los atascados (cron de respaldo).
create index if not exists idx_sync_jobs_status
  on sync_jobs (status, updated_at desc);

alter table sync_jobs enable row level security;

-- El service role (endpoints del sync) bypassa RLS. El front (cliente anon) solo
-- NECESITA leer para pintar la barra de progreso.
do $$ begin
  create policy "anon_read_sync_jobs" on sync_jobs
    for select to anon using (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "authenticated_read_sync_jobs" on sync_jobs
    for select to authenticated using (true);
exception when duplicate_object then null; end $$;
