-- ============================================================================
-- Web Push subscriptions
-- Una fila por (endpoint), cada navegador/dispositivo donde Fátima activó las
-- notificaciones queda registrado aquí. Sin user_id: hoy solo hay una usuaria.
-- ============================================================================

create table if not exists push_subscriptions (
  id uuid primary key default uuid_generate_v4(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists idx_push_subscriptions_created
  on push_subscriptions (created_at desc);

alter table push_subscriptions enable row level security;

-- El service role (webhook / endpoint subscribe) bypassa RLS automáticamente.
-- Mantenemos sin policies para anon/authenticated mientras /bandeja no tenga
-- auth real; cuando entre auth, agregar policy por user_id.
