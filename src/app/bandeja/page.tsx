import { unstable_noStore as noStore } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireUser } from "@/lib/auth/session";
import { BandejaClient } from "./bandeja-client";
import type { PendingActionRow } from "@/lib/types";
import { UserMenu } from "@/components/user-menu";

// SSR siempre — datos frescos en cada visita.
// Realtime se encarga del resto en el cliente.
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

export default async function BandejaPage() {
  // Belt-and-suspenders contra cualquier capa de cache (RSC, Vercel CDN).
  noStore();

  // Doble barrera: el middleware ya redirige, pero si alguien cambia el
  // matcher, la página sigue sin servir datos sin sesión.
  await requireUser();

  const supabase = createClient();

  // Incluimos 'fitune_pending' además de 'pending' porque esos rows
  // necesitan que Fátima les dé "Reintentar" después de que se regenere la sesión.
  const { data: pending, error } = await supabase
    .from("pending_actions")
    .select("*")
    .in("status", ["pending", "fitune_pending"])
    .order("created_at", { ascending: false });

  if (error) {
    return (
      <main className="container mx-auto max-w-4xl px-6 py-12">
        <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg">
          <strong>Error cargando la bandeja:</strong> {error.message}
          <p className="mt-2 text-sm">
            Verifica tu .env.local y que el schema.sql se haya corrido en
            Supabase.
          </p>
        </div>
      </main>
    );
  }

  // Total counts por tipo (para los badges de los tabs)
  const counts = (pending ?? []).reduce(
    (acc, p) => {
      acc[p.type as keyof typeof acc] = (acc[p.type as keyof typeof acc] ?? 0) + 1;
      acc.total++;
      return acc;
    },
    { cliente: 0, membresia: 0, reserva: 0, total: 0 }
  );

  return (
    <BandejaClient
      initialActions={(pending ?? []) as PendingActionRow[]}
      initialCounts={counts}
      userMenu={<UserMenu />}
    />
  );
}
