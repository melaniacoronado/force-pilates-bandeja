-- ============================================================================
-- FIX: el índice parcial no es compatible con ON CONFLICT.
-- Lo reemplazamos por una UNIQUE constraint completa.
-- Postgres permite múltiples NULL en columnas UNIQUE por default (NULLS
-- DISTINCT), así que las filas viejas sin whatsapp_message_id siguen
-- conviviendo sin conflicto.
-- ============================================================================

drop index if exists idx_pending_actions_whatsapp_msg_id;

alter table pending_actions
  add constraint pending_actions_whatsapp_message_id_key
  unique (whatsapp_message_id);
