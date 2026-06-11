-- ============================================================================
-- 20260611_active_includes_consumed.sql
-- Cambia la definición de "membresía activa": un paquete que ya consumió todos
-- sus créditos pero AÚN NO VENCE (fecha_fin >= hoy) debe seguir apareciendo como
-- la membresía activa del cliente, con 0 créditos disponibles — no caer a
-- "Sin paquete activo".
--
-- Pedido de Mel (2026-06-11): ej. Valeria — clienta nueva, compró Sesión Prueba
-- (1 crédito), reservó y lo gastó. Mientras el paquete no expire, quiere verlo
-- como activo con 0 restantes (la UI ya pinta el 0 en rojo).
--
-- Antes: la vista exigía `sesiones_usadas < sesiones_totales`, así que al
-- consumirse caía a "Sin paquete". Ahora solo exige `fecha_fin >= current_date`.
--
-- Si un cliente tiene VARIAS membresías vigentes, preferimos la que TODAVÍA tiene
-- créditos (o Ilimitado); entre empates, la de fecha_fin más lejana. Así un
-- paquete fresco gana sobre uno ya consumido.
--
-- OJO (gotcha conocido): la vista usa `select c.*`, que Postgres congela al
-- crearla. Recreamos con DROP + CREATE.
-- ============================================================================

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
  order by
    (paquete = 'Ilimitado' or sesiones_usadas < sesiones_totales) desc,
    fecha_fin desc
  limit 1
) m on true;
