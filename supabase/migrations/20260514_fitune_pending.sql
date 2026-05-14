-- ============================================================================
-- Soporte para retry de acciones que fallaron solo en FitTune.
--
-- Hasta ahora, si Supabase guardaba el dato local OK pero el executor de
-- FitTune fallaba (sesión expirada, Cloudflare, etc), la row se marcaba como
-- 'confirmed' igual y Fátima creía que FitTune sí había procesado. Mal.
--
-- Cambios:
--   1. Nuevo estado 'fitune_pending' → "Supabase OK, FitTune pendiente".
--   2. Columna confirm_payload jsonb → guarda el input que Fátima usó al
--      Confirmar, para que el retry pueda reejecutar con los mismos datos
--      sin tener que volver a pedírselos.
-- ============================================================================

-- Agregar valor al enum (no removible una vez agregado — eso es OK).
alter type action_status add value if not exists 'fitune_pending';

alter table pending_actions
  add column if not exists confirm_payload jsonb;
