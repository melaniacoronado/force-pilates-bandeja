-- ============================================================================
-- 20260611_sync_credits.sql
-- Sincroniza los CRÉDITOS RESTANTES reales de cada membresía activa, leyéndolos
-- directo de FitTune (página /admin/app/clients/{fitune_id}/edit → tab
-- "Membresías" → "X de Y créditos restantes").
--
-- Por qué: la bandeja solo descuenta las reservas que ELLA procesa, pero la
-- mayoría se hacen directo en FitTune (Wellhub/TotalPass/app) y no tocan el
-- contador local → "sesiones restantes" en /clientes quedaba viejo. FitTune ya
-- lleva el conteo exacto (refleja TODAS las reservas, incluidas las que la
-- bandeja registra), así que lo CONSULTAMOS en vez de recalcular.
--
-- Decisión con Mel (2026-06-11): FitTune es la fuente de verdad de créditos.
-- El sync setea memberships.sesiones_usadas = sesiones_totales - restantes.
-- ============================================================================

-- ── 1. Nuevo valor en el enum sync_kind ─────────────────────────────────────
-- (ALTER TYPE ... ADD VALUE no puede usarse en la misma tx que lo consume, pero
--  acá solo lo agregamos — corre OK.)
ALTER TYPE sync_kind ADD VALUE IF NOT EXISTS 'credits';

-- ── 2. Marca de cuándo se sincronizaron los créditos de cada membresía ──────
-- Se usa para ROTAR el scraping: como cada cliente requiere navegar a su página
-- (lento en Browserbase) y Vercel Hobby corta a los 60s, cada corrida procesa
-- las membresías con credits_synced_at más viejo (nulls primero) y avanza el
-- cursor. En 1-2 corridas cubre todas. NULL = nunca se le consultaron créditos.
ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS credits_synced_at timestamptz;

COMMENT ON COLUMN memberships.credits_synced_at IS
  'Última vez que se leyeron los créditos restantes desde FitTune para esta membresía. NULL = nunca. Se usa para rotar el scraping bajo el límite de 60s de Vercel.';
