-- ============================================================================
-- SYNC FITUNE → APP (v1: solo clientes)  ·  2026-06-08
-- ============================================================================
--
-- Hasta ahora la data fluía app → FitTune (crearCliente / asignarMembresia /
-- registrarReserva). Esta migración habilita la dirección inversa: traer
-- clientes desde FitTune y reflejarlos en la app.
--
-- Mecanismo: se descarga el export CSV de contactos de FitTune (vía Browserbase,
-- porque cf_clearance está atado a la IP residencial) y se hace upsert en
-- `clients` por fitune_id (fallback email). NO se borran clientes locales que no
-- aparezcan en el export — solo inserta y actualiza.
--
-- `sync_runs` es una bitácora de cada corrida (manual o nocturna) para auditar
-- qué pasó y poder mostrar "última sincronización hace X" en la UI.
--
-- Pegar en Supabase → SQL Editor → Run.
-- ============================================================================

-- ── 1. Teléfono en clients ──────────────────────────────────────────────────
-- El export de FitTune trae teléfono; lo guardamos cuando viene. Nullable
-- porque los clientes seed actuales no lo tienen.
ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS telefono text;

COMMENT ON COLUMN clients.telefono IS
  'Teléfono del cliente, poblado por el sync desde FitTune cuando el export lo incluye.';

-- ── 2. Bitácora de corridas de sincronización ───────────────────────────────
DO $$ BEGIN
  CREATE TYPE sync_kind AS ENUM ('clients');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE sync_trigger AS ENUM ('manual', 'scheduled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE sync_status AS ENUM ('running', 'success', 'error');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS sync_runs (
  id            uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  kind          sync_kind    NOT NULL DEFAULT 'clients',
  trigger       sync_trigger NOT NULL,
  status        sync_status  NOT NULL DEFAULT 'running',
  -- Conteos del resultado (NULL mientras corre)
  rows_seen     int,
  rows_inserted int,
  rows_updated  int,
  rows_skipped  int,
  -- Texto de error si status='error', o diagnóstico útil (ej. headers del CSV)
  detail        text,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_recent
  ON sync_runs (kind, started_at DESC);

COMMENT ON TABLE sync_runs IS
  'Bitácora de corridas de sincronización FitTune → app. Una fila por corrida (manual o nocturna).';

-- ── 3. RLS ──────────────────────────────────────────────────────────────────
ALTER TABLE sync_runs ENABLE ROW LEVEL SECURITY;

-- El service role (server actions / cron) bypassa RLS. El browser anon solo
-- necesita LEER la última corrida para mostrar "última sync hace X" en /clientes.
DO $$ BEGIN
  CREATE POLICY "anon_read_sync_runs" ON sync_runs
    FOR SELECT TO anon USING (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "authenticated_full_access" ON sync_runs
    FOR ALL TO authenticated USING (true) WITH CHECK (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
