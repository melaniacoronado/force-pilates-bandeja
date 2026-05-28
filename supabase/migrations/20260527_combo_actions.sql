-- ============================================================================
-- COMBO ACTIONS — un solo row para crear cliente + asignar membresía + reserva
-- en una sola pasada. Detectado automáticamente por el parser cuando el mensaje
-- trae las 3 señales (email + paquete + fecha/hora).
-- ============================================================================

-- 1. Nuevo valor 'combo' en el enum action_type.
--    En Postgres no podemos hacer ALTER TYPE ... ADD VALUE dentro de transacción
--    multi-statement; corre este bloque PRIMERO y haz commit (basta darle Run
--    en Supabase — cada bloque corre como tx independiente).
ALTER TYPE action_type ADD VALUE IF NOT EXISTS 'combo';

-- 2. Columna combo_progress para tracking por sub-paso.
--    Estructura: {
--      cliente:   { status: 'pending'|'done'|'failed', fitune_id?, error? },
--      membresia: { status: 'pending'|'done'|'failed', error? },
--      reserva:   { status: 'pending'|'done'|'failed', error? }
--    }
--    Solo se llena para rows con type='combo'. Permite retry parcial: el
--    executor reintenta SOLO los pasos en 'failed' o 'pending', respetando
--    los que ya están 'done'.
ALTER TABLE pending_actions
  ADD COLUMN IF NOT EXISTS combo_progress jsonb;

COMMENT ON COLUMN pending_actions.combo_progress IS
  'Sub-status por paso para action_type=combo. NULL para los otros types.';
