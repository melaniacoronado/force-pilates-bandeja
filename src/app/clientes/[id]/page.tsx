import { unstable_noStore as noStore } from "next/cache";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requireUser } from "@/lib/auth/session";
import { getMexicoToday } from "@/lib/dates";
import { ClienteDetalleView } from "./cliente-detalle-view";
import type { MembershipRow } from "@/lib/types";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

interface PageProps {
  params: { id: string };
}

export default async function ClienteDetallePage({ params }: PageProps) {
  noStore();
  // Doble barrera: el middleware ya redirige, pero si alguien cambia el
  // matcher, la página sigue sin servir datos sin sesión.
  await requireUser();

  const supabase = createClient();

  // Cliente base
  const { data: cliente, error: cErr } = await supabase
    .from("clients")
    .select("id, nombre, apellido, email, fitune_id, created_at, origen")
    .eq("id", params.id)
    .maybeSingle();

  if (cErr) {
    return (
      <main className="container mx-auto max-w-2xl px-6 py-12">
        <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg">
          <strong>Error:</strong> {cErr.message}
        </div>
      </main>
    );
  }

  if (!cliente) notFound();

  // Todas las membresías del cliente, más reciente primero
  const { data: memberships } = await supabase
    .from("memberships")
    .select(
      "id, client_id, paquete, precio, metodo_pago, sesiones_totales, sesiones_usadas, fecha_inicio, fecha_fin, fitune_id, created_at"
    )
    .eq("client_id", cliente.id)
    .order("fecha_inicio", { ascending: false });

  // Próximas reservas: pending_actions confirmadas, tipo reserva, cuyo
  // confirm_payload.cliente_id apunta a este cliente, fecha >= hoy.
  // Filtramos en JS por fecha porque confirm_payload es jsonb y el rango
  // de fechas vive ahí dentro.
  const { data: pendingReservas } = await supabase
    .from("pending_actions")
    .select("id, parsed_data, confirm_payload, confirmed_at, status, fitune_response")
    .eq("type", "reserva")
    .in("status", ["confirmed", "fitune_pending"])
    .order("confirmed_at", { ascending: false })
    .limit(50);

  // Día calendario en MX (no UTC) — sino el corte de "próximas reservas"
  // se mueve un día desde las 18:00 hora local. Ver src/lib/dates.ts.
  const todayIso = getMexicoToday();

  // (a) Reservas hechas por la BANDEJA (pending_actions confirmadas).
  const proximasBandeja = (pendingReservas ?? [])
    .filter((row) => {
      const cp = row.confirm_payload as { cliente_id?: string; fecha?: string } | null;
      if (!cp) return false;
      if (cp.cliente_id !== cliente.id) return false;
      if (!cp.fecha) return false;
      return cp.fecha >= todayIso;
    })
    .map((row) => ({
      id: row.id as string,
      parsed_data: (row.parsed_data ?? {}) as Record<string, unknown>,
      confirm_payload: (row.confirm_payload ?? null) as Record<string, unknown> | null,
      confirmed_at: (row.confirmed_at ?? null) as string | null,
      status: (row.status ?? "confirmed") as string,
    }));

  // (b) Reservas REALES sincronizadas de FitTune (tabla reservations) — incluyen
  // las hechas directo en FitTune / Wellhub / TotalPass, que la bandeja no ve.
  // Match por client_id o por correo (el sync linkea por email→nombre y a veces
  // queda sin client_id). Futuras y no canceladas.
  const orFilter = cliente.email
    ? `client_id.eq.${cliente.id},correo.eq.${cliente.email}`
    : `client_id.eq.${cliente.id}`;
  const { data: syncedReservas } = await supabase
    .from("reservations")
    .select("id, fecha, hora, clase, estado")
    .or(orFilter)
    .gte("fecha", todayIso)
    .neq("estado", "Cancelado")
    .order("fecha", { ascending: true })
    .limit(50);

  // Dedupe: una reserva hecha por la bandeja también aparece sincronizada.
  // Clave (fecha|hora|clase) normalizada; si ya está en la bandeja, no la repito.
  const norm = (s?: string | null) => (s ?? "").trim().toLowerCase();
  const bandejaKeys = new Set(
    proximasBandeja.map((r) => {
      const cp = r.confirm_payload as { clase?: string; fecha?: string; hora?: string } | null;
      return `${norm(cp?.fecha)}|${norm(cp?.hora)}|${norm(cp?.clase)}`;
    })
  );
  const syncedAsRows = (syncedReservas ?? [])
    .filter(
      (r) =>
        !bandejaKeys.has(
          `${norm(r.fecha as string)}|${norm(r.hora as string)}|${norm(r.clase as string)}`
        )
    )
    .map((r) => ({
      id: `res-${r.id as string}`,
      parsed_data: {} as Record<string, unknown>,
      confirm_payload: {
        clase: r.clase as string,
        fecha: r.fecha as string,
        hora: r.hora as string,
      } as Record<string, unknown>,
      confirmed_at: null as string | null,
      status: "confirmed" as string,
    }));

  // Unir y ordenar por fecha, luego hora.
  const proximasReservas = [...proximasBandeja, ...syncedAsRows].sort((a, b) => {
    const ca = a.confirm_payload as { fecha?: string; hora?: string } | null;
    const cb = b.confirm_payload as { fecha?: string; hora?: string } | null;
    const fa = ca?.fecha ?? "";
    const fb = cb?.fecha ?? "";
    if (fa !== fb) return fa < fb ? -1 : 1;
    const ha = ca?.hora ?? "";
    const hb = cb?.hora ?? "";
    return ha < hb ? -1 : ha > hb ? 1 : 0;
  });

  return (
    <ClienteDetalleView
      cliente={cliente}
      memberships={(memberships ?? []) as MembershipRow[]}
      proximasReservas={proximasReservas}
    />
  );
}
