-- ============================================================================
-- Soporte para alertas administrativas (separadas de las notifs a Fátima).
--
-- 1) push_subscriptions.is_admin → marca un dispositivo como receptor de
--    alertas técnicas (sesión FitTune expirada, errores del sistema, etc).
--    El resto recibe solo las notifs de nuevos mensajes (donde
--    is_admin se ignora).
--
-- 2) fitune_sessions.last_alert_at → timestamp del último push enviado por
--    "sesión expirada". Sirve como throttle — evita un push
--    cada vez que un confirm falla durante una expiración (puede haber
--    varios confirms en cola).
-- ============================================================================

alter table push_subscriptions
  add column if not exists is_admin boolean not null default false;

create index if not exists idx_push_subscriptions_admin
  on push_subscriptions (is_admin)
  where is_admin = true;

alter table fitune_sessions
  add column if not exists last_alert_at timestamptz;
