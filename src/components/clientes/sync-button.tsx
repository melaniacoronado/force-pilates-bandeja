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
import {
  syncClientsStep,
  syncMembershipsStep,
  syncReservationsStep,
} from "@/app/clientes/sync-actions";
import type { SyncRunSummary } from "@/lib/fitune/run-clients-sync";
import type { MembershipsSyncRunSummary } from "@/lib/fitune/run-memberships-sync";
import { cn } from "@/lib/utils";

export interface LastSyncInfo {
  finished_at: string | null;
  started_at: string | null;
  status: "running" | "success" | "error";
}

export function SyncButton({ lastSync }: { lastSync: LastSyncInfo | null }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  // Resultado local de la última corrida disparada desde este botón. Se muestra
  // de inmediato sin esperar a que el server re-fetchee (que a veces no actualiza
  // el prop si el sync falló o si hay cache).
  const [local, setLocal] = useState<{
    status: "success" | "error";
    at: number;
  } | null>(null);
  const running = busy || isPending;

  async function onClick() {
    if (running) return;
    setBusy(true);
    const toastId = toast.loading("Sincronizando clientes…");
    try {
      // Tres requests separados: cada uno corre en su propia función de Vercel
      // (60s c/u). Si uno falla (timeout de red), seguimos con los demás para no
      // perder esa parte. Orden: clientes → membresías → reservas.
      let c: SyncRunSummary | null = null;
      try {
        c = await syncClientsStep();
      } catch {
        c = null;
      }
      toast.loading("Sincronizando membresías…", { id: toastId });
      let m: MembershipsSyncRunSummary | null = null;
      try {
        m = await syncMembershipsStep();
      } catch {
        m = null;
      }
      toast.loading("Sincronizando reservas…", { id: toastId });
      const r = await syncReservationsStep(c, m);
      const cOk = c?.ok ?? false;
      const mOk = m?.ok ?? false;
      const anyOk = cOk || mOk || r.ok;
      if (anyOk) {
        const cChanged = (c?.inserted || 0) + (c?.updated || 0);
        const mChanged = (m?.inserted || 0) + (m?.updated || 0);
        const rChanged = (r.inserted || 0) + (r.updated || 0);
        let msg: string;
        if (cChanged === 0 && mChanged === 0 && rChanged === 0) {
          msg = "Al día · sin cambios nuevos";
        } else {
          const parts: string[] = [];
          if (cChanged) parts.push(`${c?.inserted ?? 0} clientes`);
          if (mChanged) parts.push(`${m?.inserted ?? 0} membresías`);
          if (rChanged) parts.push(`${r.inserted} reservas`);
          msg = `Listo · ${parts.join(" · ") || "actualizado"}`;
        }
        // Si alguna parte falló, avisar sin bloquear el éxito de las demás.
        const failed: string[] = [];
        if (!cOk) failed.push("clientes");
        if (!mOk) failed.push("membresías");
        if (!r.ok) failed.push("reservas");
        if (failed.length) {
          toast.warning(`${msg} · ojo: falló ${failed.join(" y ")}`, {
            id: toastId,
            duration: 9000,
          });
        } else {
          toast.success(msg, { id: toastId });
        }
        setLocal({ status: "success", at: Date.now() });
      } else {
        toast.error(c?.error ?? m?.error ?? r.error ?? "No se pudo sincronizar", {
          id: toastId,
          duration: 9000,
        });
        setLocal({ status: "error", at: Date.now() });
      }
    } catch {
      toast.error("Error inesperado en la sincronización", { id: toastId });
      setLocal({ status: "error", at: Date.now() });
    } finally {
      setBusy(false);
      // Refrescar SIEMPRE (ok o falló) para traer el último sync_run del server.
      startTransition(() => router.refresh());
    }
  }

  // El estado local (recién disparado) tiene prioridad sobre el prop del server.
  const effective: LastSyncInfo | null = local
    ? {
        status: local.status,
        finished_at: new Date(local.at).toISOString(),
        started_at: new Date(local.at).toISOString(),
      }
    : lastSync;

  // Un sync real dura <60s. Si una corrida lleva >90s en "running", está muerta
  // (la función de Vercel murió antes de cerrarla) — NO la mostramos como activa.
  const STALE_MS = 90_000;
  const isStaleRunning =
    effective?.status === "running" &&
    !running &&
    (!effective.started_at ||
      Date.now() - new Date(effective.started_at).getTime() > STALE_MS);

  const isError = effective?.status === "error" || isStaleRunning;

  let label = "Nunca sincronizado";
  if (running || (effective?.status === "running" && !isStaleRunning)) {
    label = "Sincronizando…";
  } else if (isStaleRunning) {
    label = "Última sync no terminó";
  } else if (effective?.status === "error") {
    label = "Última sync falló";
  } else if (effective?.finished_at) {
    const ago = formatDistanceToNow(new Date(effective.finished_at), {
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
          isError ? "text-destructive" : "text-muted-foreground"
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
