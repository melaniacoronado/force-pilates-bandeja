-- ============================================================================
-- 20260610_client_origen.sql
-- Agrega la "Fuente principal" del contacto (de dónde viene el cliente) que ya
-- trae el CSV de contactos de FitTune: FitTune / Wellhub / TotalPass.
-- Se muestra como chip en cada cliente (/clientes).
-- ============================================================================

alter table clients add column if not exists origen text;

comment on column clients.origen is
  'Fuente principal del contacto en FitTune (FitTune/Wellhub/TotalPass). Viene de la columna "Fuente principal" del CSV de contactos.';
