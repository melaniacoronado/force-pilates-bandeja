-- ============================================================================
-- SYNC FITUNE → APP (v2: membresías)  ·  2026-06-09
-- ============================================================================
--
-- Extiende el sync inverso (FitTune → app) a las MEMBRESÍAS. La v1 (2026-06-08)
-- traía solo clientes; ahora reflejamos también los paquetes vendidos en FitTune.
--
-- Mecanismo: igual que clientes — se scrapea el reporte de Metabase de FitTune
-- vía Browserbase (cf_clearance atado a IP residencial) y se hace upsert
-- NO destructivo en `memberships`. Dedup por (client_id + paquete + fecha_inicio)
-- — decisión de Mel 2026-06-09 (el reporte puede no traer un ID único de venta).
--
-- NO borra membresías locales ausentes del export (las creadas por la bandeja
-- deben preservarse). Solo inserta nuevas y actualiza campos cambiados.
--
-- Pegar en Supabase → SQL Editor → Run.
-- ============================================================================

-- ── 1. Nuevo valor en el enum sync_kind ─────────────────────────────────────
-- La bitácora sync_runs.kind ahora distingue 'clients' vs 'memberships'.
-- ADD VALUE no puede usarse en la misma transacción donde el valor se consume,
-- pero acá solo lo agregamos (el código lo usará en corridas posteriores).
ALTER TYPE sync_kind ADD VALUE IF NOT EXISTS 'memberships';

-- ── 2. Marca de origen del sync en memberships (opcional, para auditar) ──────
-- `synced_at` queda NULL para membresías creadas por la bandeja; se setea cuando
-- una corrida de sync la trae/actualiza desde FitTune. Sirve para distinguir el
-- origen sin tocar el resto del flujo (la bandeja nunca lo escribe).
ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS synced_at timestamptz;

COMMENT ON COLUMN memberships.synced_at IS
  'Última vez que el sync FitTune→app tocó esta fila. NULL = creada por la bandeja.';

-- Nota: no agregamos UNIQUE constraint para el dedup porque el matching
-- (client_id + paquete + fecha_inicio) se resuelve en el código del sync, que
-- carga las membresías existentes y hace diff. Una constraint rígida arriesgaría
-- romper inserts legítimos de la bandeja (mismo cliente recompra el mismo paquete
-- el mismo día es válido). El sync es idempotente por su lógica de diff.
