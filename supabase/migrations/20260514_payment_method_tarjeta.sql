-- ============================================================================
-- 2026-05-14 — Agregar 'Tarjeta' al enum payment_method
-- ============================================================================
-- Necesario para registrar manualmente membresías pagadas con tarjeta.
-- "Tarjeta" NO se expone en la UI del bandeja (Fátima no lo verá en el
-- selector) — solo existe para inserts directos por SQL/script.
--
-- ALTER TYPE ADD VALUE no se puede correr dentro de una transacción multi-
-- statement, por eso este archivo solo trae la sentencia y nada más.
-- ============================================================================

alter type payment_method add value if not exists 'Tarjeta';
