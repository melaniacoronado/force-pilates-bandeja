-- ============================================================================
-- CLEANUP TOTAL  ·  2026-06-10
-- Borra bandeja + membresías + clientes para re-sincronizar desde cero con el
-- estado ACTUAL de FitTune. IRREVERSIBLE (no hay backup, decisión de Mel).
--
-- Orden: pending_actions (sin FK) → memberships (FK→clients ON DELETE CASCADE)
-- → clients. Las membresías igual caerían por el cascade al borrar clients,
-- pero se hace explícito para que el conteo sea claro.
--
-- NO toca: sync_runs (bitácora), push_subscriptions, fitune_sessions (auth/push).
--
-- Pegar en Supabase → SQL Editor → Run.
-- ============================================================================

begin;

delete from pending_actions;
delete from memberships;
delete from clients;

-- Verificación (deben quedar en 0):
-- select count(*) from clients;
-- select count(*) from memberships;
-- select count(*) from pending_actions;

commit;
