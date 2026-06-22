-- ============================================================================
-- 20260622_sync_jobs_realtime.sql
-- Habilita Supabase Realtime en `sync_jobs`.
--
-- Motivación (pedido de Mel 2026-06-22): el aviso de resultados del sync ("X
-- nuevas · Y actualizadas" + nombres) hoy solo lo ve el dispositivo que apretó
-- "Sincronizar" (se llena vía polling local). Cuando el sync corre SOLO (cron
-- horario) ningún navegador sondea, así que nadie ve el aviso.
--
-- Con `sync_jobs` en la publicación de Realtime, el front se suscribe y, en
-- cuanto un job pasa a done/error, TODAS las apps abiertas se enteran al
-- instante y muestran el aviso (que se lee del servidor → es compartido).
--
-- RLS ya permite SELECT a anon/authenticated (ver 20260612_sync_jobs.sql), así
-- que los clientes anon reciben los eventos sin cambios de política.
-- ============================================================================

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'sync_jobs'
  ) then
    alter publication supabase_realtime add table sync_jobs;
  end if;
end $$;
