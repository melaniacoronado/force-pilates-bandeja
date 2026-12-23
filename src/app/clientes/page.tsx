import { unstable_noStore as noStore } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireUser } from "@/lib/auth/session";
import { originLabel } from "@/lib/catalog";
import { ClientesClient } from "./clientes-client";
import type { ClienteListItem } from "@/lib/types";
import { UserMenu } from "@/components/user-menu";

// Mismo combo que /bandeja: data siempre fresca, sin cache en ninguna capa.
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";
// El server action de sincronización (syncClientsNow) corre en esta ruta y usa
// Browserbase + Metabase (lento). Sin esto, Vercel lo mataría a los ~10s.
export const maxDuration = 60;

export default async function ClientesPage() {
  noStore();
  // Doble barrera: el middleware ya redirige, pero si alguien cambia el
  // matcher, la página sigue sin servir datos sin sesión.
  await requireUser();

  const supabase = createClient();

  // Usamos la view clients_with_active_package del schema — ya hace el
  // left-join con la membresía vigente más reciente y calcula sesiones_restantes.
  const { data, error } = await supabase
    .from("clients_with_active_package")
    .select(
      "id, nombre, apellido, email, fitune_id, membership_id, paquete_activo, sesiones_restantes, paquete_vence, created_at, origen"
    )
    .order("nombre", { ascending: true });

  if (error) {
    return (
      <main className="container mx-auto max-w-2xl px-6 py-12">
        <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg">
          <strong>Error cargando clientes:</strong> {error.message}
        </div>
      </main>
    );
  }

  // El origen ("Fuente principal": FitTune/Wellhub/TotalPass) viene en la columna
  // `clients.origen`, poblada por el sync de clientes desde el CSV de contactos
  // (y por el backfill inicial). Lo normalizamos por si llega crudo.
  const clientes = (data ?? []).map((c) => ({
    ...(c as ClienteListItem),
    origen: originLabel((c as ClienteListItem).origen),
  })) as ClienteListItem[];

  // Última corrida de sync para mostrar "sincronizado hace X" en la UI.
  const { data: lastRun } = await supabase
    .from("sync_runs")
    .select("status, finished_at, started_at")
    .eq("kind", "clients")
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const lastSync = lastRun
    ? {
        status: lastRun.status as "running" | "success" | "error",
        finished_at: (lastRun.finished_at as string | null) ?? null,
        started_at: (lastRun.started_at as string | null) ?? null,
      }
    : null;

  return (
    <ClientesClient
      initialClientes={clientes}
      lastSync={lastSync}
      userMenu={<UserMenu />}
    />
  );
}
