"use client";

/**
 * Botón "Sincronizar" para /clientes.
 * Dispara la sincronización manual FitTune → app (server action) y muestra
 * cuándo fue la última corrida. La nocturna la maneja el cron de Vercel.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { es } from "date-fns/locale";
import { syncClientsNow } from "@/app/clientes/sync-actions";
import { cn } from "@/lib/utils";

export interface LastSyncInfo {
  finished_at: string | null;
  status: "running" | "success" | "error";
}

export function SyncButton({ lastSync }: { lastSync: LastSyncInfo | null }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const running = busy || isPending;

  async function onClick() {
    if (running) return;
    setBusy(true);
    const toastId = toast.loading("Sincronizando clientes desde FitTune…");
    try {
      const res = await syncClientsNow();
      if (res.ok) {
        toast.success(
          res.inserted || res.updated
            ? `Listo · +${res.inserted} nuevos · ${res.updated} actualizados`
            : "Al día · sin cambios nuevos",
          { id: toastId }
        );
        startTransition(() => router.refresh());
      } else {
        toast.error(res.error ?? "No se pudo sincronizar", {
          id: toastId,
          duration: 9000,
        });
      }
    } catch {
      toast.error("Error inesperado en la sincronización", { id: toastId });
    } finally {
      setBusy(false);
    }
  }

  let label = "Nunca sincronizado";
  if (lastSync?.status === "error") {
    label = "Última sync falló";
  } else if (lastSync?.finished_at) {
    const ago = formatDistanceToNow(new Date(lastSync.finished_at), {
      addSuffix: true,
      locale: es,
    });
    label = `Sincronizado ${ago}`;
  }

  return (
    <div className="flex items-center gap-2.5">
      <span
        className={cn(
          "text-[12px] font-medium",
          lastSync?.status === "error"
            ? "text-destructive"
            : "text-muted-foreground"
        )}
      >
        {label}
      </span>
      <button
        type="button"
        onClick={onClick}
        disabled={running}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full border border-border/70",
          "bg-card px-3 py-1.5 text-[13px] font-semibold text-foreground",
          "transition-colors hover:bg-muted disabled:opacity-60",
          "disabled:cursor-not-allowed"
        )}
      >
        <RefreshCw className={cn("w-3.5 h-3.5", running && "animate-spin")} />
        {running ? "Sincronizando…" : "Sincronizar"}
      </button>
    </div>
  );
}
