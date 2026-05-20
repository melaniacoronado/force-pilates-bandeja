import { unstable_noStore as noStore } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { ClientesClient } from "./clientes-client";
import type { ClienteListItem } from "@/lib/types";

// Mismo combo que /bandeja: data siempre fresca, sin cache en ninguna capa.
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

export default async function ClientesPage() {
  noStore();
  const supabase = createServiceClient();

  // Usamos la view clients_with_active_package del schema — ya hace el
  // left-join con la membresía vigente más reciente y calcula sesiones_restantes.
  const { data, error } = await supabase
    .from("clients_with_active_package")
    .select(
      "id, nombre, apellido, email, fitune_id, membership_id, paquete_activo, sesiones_restantes, paquete_vence"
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

  const clientes = (data ?? []) as ClienteListItem[];

  return <ClientesClient initialClientes={clientes} />;
}
