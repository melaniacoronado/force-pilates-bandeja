-- ============================================================================
-- Idempotencia para el webhook de WhatsApp.
-- Cada mensaje de Meta trae un `id` único. Si Meta reintenta (porque tardamos
-- más de 5s en responder 200), el segundo insert tendrá el mismo id y la
-- restricción UNIQUE lo rechaza — evitando duplicados en /bandeja.
--
-- En Postgres, UNIQUE permite múltiples NULL, así que las filas existentes
-- sin id no se ven afectadas.
-- ============================================================================

alter table pending_actions
  add column if not exists whatsapp_message_id text;

create unique index if not exists idx_pending_actions_whatsapp_msg_id
  on pending_actions (whatsapp_message_id)
  where whatsapp_message_id is not null;
