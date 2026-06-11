import { unstable_noStore as noStore } from "next/cache";
import { notFound } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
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
  const supabase = createServiceClient();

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
  const proximasReservas = (pendingReservas ?? []).filter((row) => {
    const cp = row.confirm_payload as { cliente_id?: string; fecha?: string } | null;
    if (!cp) return false;
    if (cp.cliente_id !== cliente.id) return false;
    if (!cp.fecha) return false;
    return cp.fecha >= todayIso;
  });

  return (
    <ClienteDetalleView
      cliente={cliente}
      memberships={(memberships ?? []) as MembershipRow[]}
      proximasReservas={proximasReservas}
    />
  );
}
