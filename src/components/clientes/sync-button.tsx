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

// ─── Store de progreso a NIVEL DE MÓDULO ─────────────────────────────────────
// El progreso del sync no puede ser estado local del componente: al navegar
// entre /clientes y /agenda (o al remontar por revalidatePath), montaría un
// SyncButton nuevo con el progreso en null y la barra desaparecería, aunque el
// bucle siga corriendo en la instancia vieja. Con un singleton de módulo el
// progreso sobrevive navegación/remontes (mismo contexto JS), y todas las
// instancias montadas lo leen vía el evento. El trickle también vive aquí (un
// solo intervalo) para no multiplicarlo por instancia.
const SYNC_PROGRESS_EVENT = "force-sync-progress";
let progValue: number | null = null;
let progPhase = "";
let progCap = 0;
let progTimer: ReturnType<typeof setInterval> | null = null;

function emitProgress(): void {
  try {
    window.dispatchEvent(new CustomEvent(SYNC_PROGRESS_EVENT));
  } catch {
    // sin CustomEvent — no es crítico.
  }
}
function startTrickle(): void {
  if (progTimer != null || typeof window === "undefined") return;
  progTimer = setInterval(() => {
    if (progValue == null) return;
    if (progValue < progCap) {
      progValue = Math.min(progCap, progValue + Math.max(0.15, (progCap - progValue) * 0.05));
      emitProgress();
    }
  }, 350);
}
function stopTrickle(): void {
  if (progTimer != null) {
    clearInterval(progTimer);
    progTimer = null;
  }
}
/** Avanza a una fase: fija etiqueta + tope y sube el progreso a un piso mínimo. */
function progStage(floor: number, cap: number, phase: string): void {
  progPhase = phase;
  progCap = cap;
  progValue = progValue == null ? floor : Math.max(progValue, floor);
  startTrickle();
  emitProgress();
}
function progFinish(): void {
  progValue = 100;
  progPhase = "";
  progCap = 100;
  stopTrickle();
  emitProgress();
}
function progClear(): void {
  progValue = null;
  progPhase = "";
  progCap = 0;
  stopTrickle();
  emitProgress();
}
function readProgress(): { value: number; phase: string } | null {
  return progValue == null ? null : { value: progValue, phase: progPhase };
}

// ─── Orquestación del sync A NIVEL DE MÓDULO ─────────────────────────────────
// Antes el bucle vivía en el onClick del componente, atado a la página: al
// navegar entre /clientes y /agenda la instancia se desmontaba y el proceso se
// interrumpía (había que re-picar). Aquí el bucle es una función de módulo: el
// botón solo la dispara, y sigue corriendo aunque cambies de página (mismo
// contexto JS, sin desmontes que la maten). Cualquier SyncButton montado lee el
// progreso del store y se entera del fin por SYNC_DONE_EVENT.
// (Sigue siendo client-side: cerrar/segundo-plano la app sí la detiene — eso
// requeriría mover la orquestación al servidor.)
const SYNC_DONE_EVENT = "force-sync-done";
let syncRunning = false;
let lastFinish: { status: "success" | "error"; at: number } | null = null;

function readRunning(): boolean {
  return syncRunning;
}
function readLastFinish(): { status: "success" | "error"; at: number } | null {
  return lastFinish;
}

async function runSync(): Promise<void> {
  if (syncRunning) return;
  syncRunning = true;
  progStage(4, 15, "Sincronizando clientes…"); // emite → refleja "corriendo"
  try {
    let c: SyncRunSummary | null = null;
    try {
      c = await syncClientsStep();
    } catch {
      c = null;
    }

    progStage(17, 27, "Sincronizando membresías…");
    let m: MembershipsSyncRunSummary | null = null;
    try {
      m = await syncMembershipsStep();
    } catch {
      m = null;
    }

    progStage(29, 38, "Sincronizando reservas…");
    let r: ReservationsSyncRunSummary | null = null;
    try {
      r = await syncReservationsStep();
    } catch {
      r = null;
    }

    progStage(40, 48, "Actualizando créditos…");
    const cr: CreditsSyncRunSummary = await syncCreditsStep(c, m, r);
    const roundSince = cr.roundSince ?? new Date().toISOString();

    let crTotal = { ok: cr.ok, updated: cr.updated, newNames: [...cr.newNames] };
    let last = cr;
    let guard = 0;
    // Progreso de créditos por contador real: R0 = pendientes tras el 1er batch;
    // la barra va de 40% a 96% conforme `remaining` baja a 0.
    const R0 = cr.remaining;
    const creditsProg = (remaining: number) =>
      !R0 || R0 <= 0
        ? 96
        : 40 + 56 * Math.min(1, Math.max(0, (R0 - remaining) / R0));
    const creditsStage = (remaining: number) =>
      progStage(
        creditsProg(remaining),
        creditsProg(Math.max(0, remaining - 5)),
        remaining > 0
          ? `Actualizando créditos… faltan ${remaining}`
          : "Actualizando créditos…"
      );
    creditsStage(cr.remaining);
    while (last.ok && last.remaining > 0 && guard < 12) {
      guard++;
      creditsStage(last.remaining);
      last = await syncCreditsContinue(roundSince);
      crTotal = {
        ok: crTotal.ok && last.ok,
        updated: crTotal.updated + last.updated,
        newNames: [...crTotal.newNames, ...last.newNames].slice(0, 60),
      };
    }
    creditsStage(last.remaining);

    const crAgg: CreditsSyncRunSummary = {
      ...cr,
      ok: crTotal.ok,
      updated: crTotal.updated,
      newNames: crTotal.newNames,
      remaining: last.remaining,
    };

    // Push "sincronización terminada" al FINAL del bucle.
    await notifySyncFinished(c, m, r, crAgg).catch(() => undefined);

    const newResult: SyncResult = {
      at: Date.now(),
      clientes: c,
      membresias: m,
      reservas: r,
      creditos: crAgg,
    };
    persistResult(newResult); // emite SYNC_RESULT_EVENT → panel en todas las instancias

    const anyOk =
      (c?.ok ?? false) || (m?.ok ?? false) || (r?.ok ?? false) || crAgg.ok;
    if (anyOk) {
      lastFinish = { status: "success", at: Date.now() };
    } else {
      toast.error(
        c?.error ?? m?.error ?? r?.error ?? crAgg.error ?? "No se pudo sincronizar",
        { duration: 9000 }
      );
      lastFinish = { status: "error", at: Date.now() };
    }
    progFinish();
  } catch {
    toast.error("Error inesperado en la sincronización");
    lastFinish = { status: "error", at: Date.now() };
    progFinish();
  } finally {
    syncRunning = false;
    emitProgress(); // refleja "corriendo=false" en el botón de cualquier página
    setTimeout(() => progClear(), 700);
    try {
      window.dispatchEvent(new CustomEvent(SYNC_DONE_EVENT));
    } catch {
      // sin CustomEvent — no es crítico.
    }
  }
}

export function SyncButton({ lastSync }: { lastSync: LastSyncInfo | null }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [local, setLocal] = useState<{ status: "success" | "error"; at: number } | null>(
    () => readLastFinish()
  );
  // Resultado detallado de la última corrida, para el panel fijo.
  const [result, setResult] = useState<SyncResult | null>(null);
  // La barra, el estado "corriendo" y el resultado viven en el store de módulo,
  // así sobreviven a navegar entre páginas y a los remontes por revalidatePath.
  // Aquí solo nos re-renderizamos cuando el store emite.
  const [, forceRender] = useState(0);
  useEffect(() => {
    const onProg = () => forceRender((n) => n + 1);
    const onDone = () => {
      const lf = readLastFinish();
      if (lf) setLocal(lf);
      startTransition(() => router.refresh());
    };
    window.addEventListener(SYNC_PROGRESS_EVENT, onProg);
    window.addEventListener(SYNC_DONE_EVENT, onDone);
    return () => {
      window.removeEventListener(SYNC_PROGRESS_EVENT, onProg);
      window.removeEventListener(SYNC_DONE_EVENT, onDone);
    };
  }, [router, startTransition]);
  const prog = readProgress();
  const running = readRunning() || isPending;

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
          onClick={() => void runSync()}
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

      {/* Barra de progreso del sync (reemplaza el toast "Sincronizando…").
          Lee del store de módulo, así sobrevive al cambio entre /clientes y
          /agenda y a los remontes por revalidatePath. */}
      {prog && (
        <div className="w-full" aria-live="polite">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="truncate text-[11.5px] font-medium text-muted-foreground">
              {prog.phase || "Casi listo…"}
            </span>
            <span className="shrink-0 text-[11px] font-medium tabular-nums text-muted-foreground">
              {Math.round(prog.value)}%
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-500 ease-out"
              style={{ width: `${prog.value}%` }}
            />
          </div>
        </div>
      )}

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
