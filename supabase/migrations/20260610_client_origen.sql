-- ============================================================================
-- 20260610_client_origen.sql
-- Agrega la "Fuente principal" del contacto (de dónde viene el cliente) que ya
-- trae el CSV de contactos de FitTune: FitTune / Wellhub / TotalPass.
-- Se muestra como chip en cada cliente (/clientes).
-- ============================================================================

alter table clients add column if not exists origen text;

comment on column clients.origen is
  'Fuente principal del contacto en FitTune (FitTune/Wellhub/TotalPass). Viene de la columna "Fuente principal" del CSV de contactos.';

-- La vista clients_with_active_package usa `select c.*`, que Postgres expande al
-- crear la vista (NO se actualiza sola al agregar columnas a clients). Hay que
-- recrearla para que exponga la nueva columna `origen`. DROP + CREATE porque
-- CREATE OR REPLACE no permite insertar una columna en medio del orden.
drop view if exists clients_with_active_package;

create view clients_with_active_package as
select
  c.*,
  m.id as membership_id,
  m.paquete as paquete_activo,
  case
    when m.paquete = 'Ilimitado' then null
    else m.sesiones_totales - m.sesiones_usadas
  end as sesiones_restantes,
  m.fecha_fin as paquete_vence
from clients c
left join lateral (
  select * from memberships
  where client_id = c.id
    and fecha_fin >= current_date
    and (paquete = 'Ilimitado' or sesiones_usadas < sesiones_totales)
  order by fecha_fin desc
  limit 1
) m on true;
