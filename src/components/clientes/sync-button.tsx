"use client";

/**
 * Botón "Sincronizar" (usado en /clientes y /agenda).
 * Dispara la sincronización manual FitTune → app (clientes + membresías + reservas)
 * y muestra:
 *   - un toast arriba-centro (feedback inmediato), y
 *   - un PANEL FIJO debajo del botón con el desglose detallado + nombres de lo
 *     nuevo, que se queda hasta que lo cierres (a veces los toasts no se ven).
 */

import { useState, useTransition, useEffect } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, X, Check, AlertTriangle, Users, CreditCard, CalendarDays, Coins } from "lucide-react";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { es } from "date-fns/locale";
import {
  syncClientsStep,
  syncMembershipsStep,
  syncReservationsStep,
  syncCreditsStep,
  syncCreditsContinue,
  notifySyncFinished,
} from "@/app/clientes/sync-actions";
import type { SyncRunSummary } from "@/lib/fitune/run-clients-sync";
import type { MembershipsSyncRunSummary } from "@/lib/fitune/run-memberships-sync";
import type { ReservationsSyncRunSummary } from "@/lib/fitune/run-reservations-sync";
import type { CreditsSyncRunSummary } from "@/lib/fitune/run-credits-sync";
import { cn } from "@/lib/utils";

export interface LastSyncInfo {
  finished_at: string | null;
  started_at: string | null;
  status: "running" | "success" | "error";
}

/** Resumen genérico de una parte del sync (lo común a las 3). */
interface PartSummary {
  ok: boolean;
  inserted: number;
  updated: number;
  newNames: string[];
  error?: string;
}

interface SyncResult {
  at: number;
  clientes: PartSummary | null;
  membresias: PartSummary | null;
  reservas: PartSummary | null;
  creditos: PartSummary | null;
}

// El panel de resultados se PERSISTE en localStorage para que sobreviva a
// cambios de página / reload — solo se cierra cuando Mel pica la ✕.
const SYNC_RESULT_KEY = "force_sync_result_v1";

function loadPersistedResult(): SyncResult | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SYNC_RESULT_KEY);
    return raw ? (JSON.parse(raw) as SyncResult) : null;
  } catch {
    return null;
  }
}

// Evento in-page para avisar a CUALQUIER instancia montada de SyncButton que el
// resultado persistido cambió. Necesario porque los server actions del sync
// llaman revalidatePath() a mitad de la corrida, lo que REMONTA el SyncButton:
// el onClick original queda en la instancia vieja (desmontada) y su setResult se
// pierde. Con este evento, la instancia viva se entera y refleja el último
// resultado sin depender de ese closure.
const SYNC_RESULT_EVENT = "force-sync-result";

function persistResult(r: SyncResult | null): void {
  if (typeof window === "undefined") return;
  try {
    if (r) window.localStorage.setItem(SYNC_RESULT_KEY, JSON.stringify(r));
    else window.localStorage.removeItem(SYNC_RESULT_KEY);
  } catch {
    // localStorage lleno / bloqueado — no es crítico.
  }
  try {
    window.dispatchEvent(new CustomEvent(SYNC_RESULT_EVENT));
  } catch {
    // entornos sin CustomEvent — no es crítico.
  }
}

export function SyncButton({ lastSync }: { lastSync: LastSyncInfo | null }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<{ status: "success" | "error"; at: number } | null>(null);
  // Resultado detallado de la última corrida, para el panel fijo.
  const [result, setResult] = useState<SyncResult | null>(null);
  const running = busy || isPending;

  // Reflejar SIEMPRE el último resultado persistido: al montar (cambios de
  // página), cuando otra instancia lo guarda a mitad del sync (evento in-page
  // disparado por persistResult tras un revalidatePath/remonte), y cuando otra
  // pestaña lo cambia (evento 'storage'). Así el panel se actualiza en sitio sin
  // tener que cambiar de página.
  useEffect(() => {
    const apply = () => setResult(loadPersistedResult());
    apply(); // lectura inicial al montar
    window.addEventListener(SYNC_RESULT_EVENT, apply);
    window.addEventListener("storage", apply);
    return () => {
      window.removeEventListener(SYNC_RESULT_EVENT, apply);
      window.removeEventListener("storage", apply);
    };
  }, []);

  async function onClick() {
    if (running) return;
    setBusy(true);
    // No limpiamos el panel viejo aquí: se queda visible (con el toast de
    // progreso) y lo reemplaza el resultado nuevo vía persistResult al terminar.
    const toastId = toast.loading("Sincronizando clientes…");
    try {
      // Tres requests separados (cada uno en su propia función de Vercel, 60s).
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
      let r: ReservationsSyncRunSummary | null = null;
      try {
        r = await syncReservationsStep();
      } catch {
        r = null;
      }
      toast.loading("Actualizando créditos…", { id: toastId });
      const cr: CreditsSyncRunSummary = await syncCreditsStep(c, m, r);
      // `since` de la ronda lo genera el servidor (lo regresa el paso 4); todas
      // las continuaciones lo reusan, así se refresca a TODOS y el bucle termina
      // cuando ya pasó por todos. Un re-pico = ronda nueva = refresca de nuevo.
      const roundSince = cr.roundSince ?? new Date().toISOString();

      // Auto-encadenado: el sync de créditos hace 4 clientes por llamada (serial,
      // para no trabarse). Re-disparamos hasta que pasó por todos (remaining=0)
      // — cada llamada es su propia función de Vercel (60s). Tope de seguridad.
      let crTotal = { ok: cr.ok, updated: cr.updated, newNames: [...cr.newNames] };
      let last = cr;
      let guard = 0;
      while (last.ok && last.remaining > 0 && guard < 12) {
        guard++;
        toast.loading(`Actualizando créditos… faltan ${last.remaining}`, { id: toastId });
        last = await syncCreditsContinue(roundSince);
        crTotal = {
          ok: crTotal.ok && last.ok,
          updated: crTotal.updated + last.updated,
          newNames: [...crTotal.newNames, ...last.newNames].slice(0, 60),
        };
      }
      // Resumen agregado de créditos para el panel/toasts.
      const crAgg: CreditsSyncRunSummary = {
        ...cr,
        ok: crTotal.ok,
        updated: crTotal.updated,
        newNames: crTotal.newNames,
        remaining: last.remaining,
      };

      // Push "sincronización terminada" al FINAL del bucle (no a medias). Va a
      // todos, con o sin cambios. No bloquea el flujo si falla.
      await notifySyncFinished(c, m, r, crAgg).catch(() => undefined);

      const newResult: SyncResult = {
        at: Date.now(),
        clientes: c,
        membresias: m,
        reservas: r,
        creditos: crAgg,
      };
      setResult(newResult);
      persistResult(newResult);

      const cOk = c?.ok ?? false;
      const mOk = m?.ok ?? false;
      const rOk = r?.ok ?? false;
      const anyOk = cOk || mOk || rOk || crAgg.ok;
      if (anyOk) {
        const cChanged = (c?.inserted || 0) + (c?.updated || 0);
        const mChanged = (m?.inserted || 0) + (m?.updated || 0);
        const rChanged = (r?.inserted || 0) + (r?.updated || 0);
        const crChanged = crAgg.updated || 0;
        let msg: string;
        if (cChanged === 0 && mChanged === 0 && rChanged === 0 && crChanged === 0) {
          msg = "Al día · sin cambios nuevos";
        } else {
          const parts: string[] = [];
          if (cChanged) parts.push(`${c?.inserted ?? 0} clientes`);
          if (mChanged) parts.push(`${m?.inserted ?? 0} membresías`);
          if (rChanged) parts.push(`${r?.inserted ?? 0} reservas`);
          if (crChanged) parts.push(`${crChanged} créditos`);
          msg = `Listo · ${parts.join(" · ") || "actualizado"}`;
        }
        const failed: string[] = [];
        if (!cOk) failed.push("clientes");
        if (!mOk) failed.push("membresías");
        if (!rOk) failed.push("reservas");
        if (!crAgg.ok) failed.push("créditos");
        if (failed.length) {
          toast.warning(`${msg} · ojo: falló ${failed.join(" y ")}`, { id: toastId, duration: 9000 });
        } else {
          toast.success(msg, { id: toastId });
        }
        setLocal({ status: "success", at: Date.now() });
      } else {
        toast.error(c?.error ?? m?.error ?? r?.error ?? crAgg.error ?? "No se pudo sincronizar", {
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
      startTransition(() => router.refresh());
    }
  }

  const effective: LastSyncInfo | null = local
    ? {
        status: local.status,
        finished_at: new Date(local.at).toISOString(),
        started_at: new Date(local.at).toISOString(),
      }
    : lastSync;

  const STALE_MS = 90_000;
  const isStaleRunning =
    effective?.status === "running" &&
    !running &&
    (!effective.started_at || Date.now() - new Date(effective.started_at).getTime() > STALE_MS);
  const isError = effective?.status === "error" || isStaleRunning;

  let label = "Nunca sincronizado";
  if (running || (effective?.status === "running" && !isStaleRunning)) {
    label = "Sincronizando…";
  } else if (isStaleRunning) {
    label = "Última sync no terminó";
  } else if (effective?.status === "error") {
    label = "Última sync falló";
  } else if (effective?.finished_at) {
    label = `Sincronizado ${formatDistanceToNow(new Date(effective.finished_at), {
      addSuffix: true,
      locale: es,
    })}`;
  }

  return (
    <div className="flex w-full flex-col items-end gap-2.5">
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

      {result && (
        <SyncResultPanel
          result={result}
          onClose={() => {
            setResult(null);
            persistResult(null);
          }}
        />
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

function toPart(
  s:
    | { ok: boolean; inserted: number; updated: number; newNames: string[]; error?: string }
    | null
): PartSummary | null {
  if (!s) return { ok: false, inserted: 0, updated: 0, newNames: [], error: "No se pudo correr (red)." };
  return {
    ok: s.ok,
    inserted: s.inserted,
    updated: s.updated,
    newNames: s.newNames ?? [],
    error: s.error,
  };
}

function SyncResultPanel({ result, onClose }: { result: SyncResult; onClose: () => void }) {
  const parts: Array<{ key: string; label: string; icon: typeof Users; data: PartSummary | null }> = [
    { key: "c", label: "Clientes", icon: Users, data: toPart(result.clientes) },
    { key: "m", label: "Membresías", icon: CreditCard, data: toPart(result.membresias) },
    { key: "r", label: "Reservas", icon: CalendarDays, data: toPart(result.reservas) },
    { key: "cr", label: "Créditos", icon: Coins, data: toPart(result.creditos) },
  ];
  const anyFail = parts.some((p) => p.data && !p.data.ok);
  const totalNew = parts.reduce((a, p) => a + (p.data?.inserted ?? 0), 0);
  const totalUpd = parts.reduce((a, p) => a + (p.data?.updated ?? 0), 0);

  return (
    <div className="w-full overflow-hidden rounded-2xl border border-border/70 bg-card text-left shadow-sm">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border/50 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "flex h-5 w-5 items-center justify-center rounded-full",
              anyFail ? "bg-destructive/15 text-destructive" : "bg-success/20 text-success"
            )}
          >
            {anyFail ? <AlertTriangle className="h-3 w-3" /> : <Check className="h-3 w-3" />}
          </span>
          <span className="text-[13px] font-bold text-foreground">
            {totalNew === 0 && totalUpd === 0 && !anyFail
              ? "Al día · sin cambios"
              : `${totalNew} nuevas · ${totalUpd} actualizadas`}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted-foreground">
            {formatDistanceToNow(new Date(result.at), { addSuffix: true, locale: es })}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="rounded-full p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Partes */}
      <div className="divide-y divide-border/50">
        {parts.map((p) => (
          <PartRow key={p.key} label={p.label} icon={p.icon} data={p.data} />
        ))}
      </div>
    </div>
  );
}

function PartRow({
  label,
  icon: Icon,
  data,
}: {
  label: string;
  icon: typeof Users;
  data: PartSummary | null;
}) {
  const [open, setOpen] = useState(false);
  if (!data) return null;

  const changed = data.inserted + data.updated;
  let resumen: string;
  let tone = "text-muted-foreground";
  if (!data.ok) {
    resumen = "falló";
    tone = "text-destructive";
  } else if (changed === 0) {
    resumen = "sin cambios";
  } else {
    const bits: string[] = [];
    if (data.inserted) bits.push(`+${data.inserted} nuevas`);
    if (data.updated) bits.push(`${data.updated} actualizadas`);
    resumen = bits.join(" · ");
    tone = "text-foreground";
  }

  const hasNames = data.ok && data.newNames.length > 0;

  return (
    <div className="px-4 py-2.5">
      <button
        type="button"
        onClick={() => hasNames && setOpen((v) => !v)}
        className={cn("flex w-full items-center gap-2.5 text-left", hasNames && "cursor-pointer")}
      >
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="text-[13px] font-semibold text-foreground">{label}</span>
        <span className={cn("ml-auto text-[12.5px] font-medium tabular-nums", tone)}>
          {resumen}
        </span>
      </button>

      {/* Motivo del fallo */}
      {!data.ok && data.error && (
        <p className="mt-1 pl-[26px] text-[11.5px] leading-snug text-destructive/90">{data.error}</p>
      )}

      {/* Lista de nombres nuevos (tap para abrir) */}
      {hasNames && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="mt-0.5 pl-[26px] text-[11px] font-medium text-primary"
        >
          {open ? "Ocultar" : `Ver ${data.newNames.length} nuevas`}
        </button>
      )}
      {open && hasNames && (
        <ul className="mt-1 max-h-44 space-y-0.5 overflow-y-auto pl-[26px] pr-2">
          {data.newNames.map((n, i) => (
            <li key={i} className="truncate text-[12px] text-muted-foreground">
              · {n}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
