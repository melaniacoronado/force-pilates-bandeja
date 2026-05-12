import { unstable_noStore as noStore } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { BandejaClient } from "./bandeja-client";
import type { PendingActionRow } from "@/lib/types";

// SSR siempre — datos frescos en cada visita.
// Realtime se encarga del resto en el cliente.
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

export default async function BandejaPage() {
  // Belt-and-suspenders contra cualquier capa de cache (RSC, Vercel CDN).
  noStore();

  const supabase = createServiceClient();

  const { data: pending, error } = await supabase
    .from("pending_actions")
    .select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  // 🔍 Diagnóstico — aparecerá en Vercel Function Logs
  console.log(
    "[BandejaPage SSR] pending count:",
    pending?.length ?? 0,
    "error:",
    error?.message ?? null,
    "ids:",
    (pending ?? []).map((p) => p.id).join(",")
  );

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
    />
  );
}
