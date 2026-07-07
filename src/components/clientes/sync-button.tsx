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
import { startBackgroundSync, cancelBackgroundSync } from "@/app/clientes/sync-actions";
import { createClient } from "@/lib/supabase/client";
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

// ─── Aviso de resultados: COMPARTIDO (del servidor) ──────────────────────────
// El contenido del aviso ("X nuevas · Y actualizadas" + nombres) NO se guarda en
// localStorage del dispositivo que corrió el sync: se lee del SERVIDOR (último
// `sync_jobs` terminado). Así TODOS los usuarios ven el mismo aviso, incluido
// cuando el sync corre SOLO (cron horario) y ningún navegador estaba sondeando.
//
// Lo ÚNICO local por dispositivo es el id del job que cada quien CERRÓ: si Fátima
// pica la ✕ en su celular, solo se cierra ahí; en el de Mel sigue. Y como cada
// corrida genera un id nuevo, el aviso reaparece para todos en el siguiente sync.
interface FinishedJob {
  id: string;
  status: "done" | "error";
  result: SyncResult;
}

// Último job terminado a NIVEL DE MÓDULO: sobrevive a navegación entre páginas y
// a los remontes por revalidatePath (mismo contexto JS). Las instancias montadas
// lo leen vía el evento de abajo.
const LATEST_JOB_EVENT = "force-sync-latest-job";
let latestJob: FinishedJob | null = null;

function readLatestJob(): FinishedJob | null {
  return latestJob;
}
function setLatestJob(j: FinishedJob | null): void {
  latestJob = j;
  try {
    window.dispatchEvent(new CustomEvent(LATEST_JOB_EVENT));
  } catch {
    // entornos sin CustomEvent — no es crítico.
  }
}

// Mapea el `result` crudo de un row de sync_jobs al shape que pinta el panel.
function jobResultToSyncResult(
  raw: {
    clientes?: PartSummary | null;
    membresias?: PartSummary | null;
    reservas?: PartSummary | null;
    creditos?: PartSummary | null;
  } | null,
  at: number
): SyncResult {
  const r = raw ?? {};
  return {
    at,
    clientes: r.clientes ?? null,
    membresias: r.membresias ?? null,
    reservas: r.reservas ?? null,
    creditos: r.creditos ?? null,
  };
}

// Lee del servidor el último job done/error y lo publica al módulo. Se llama al
// montar y cada vez que Realtime avisa que un job terminó (incluido el
// automático, que ningún navegador estaba sondeando). Decisión de Mel 2026-06-22:
// se asoma SIEMPRE, en cada corrida (incluido "sin cambios"), como señal de que
// el sync sigue vivo. El dismissal es por dispositivo (id del job cerrado).
async function fetchLatestFinishedJob(): Promise<void> {
  const sb = pollSupabase ?? (pollSupabase = createClient());
  const { data } = await sb
    .from("sync_jobs")
    .select("id, status, result, updated_at")
    .in("status", ["done", "error"])
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data) return;
  const row = data as unknown as {
    id: string;
    status: string;
    result: SyncJobRow["result"];
    updated_at: string;
  };
  setLatestJob({
    id: row.id,
    status: row.status === "error" ? "error" : "done",
    result: jobResultToSyncResult(row.result, new Date(row.updated_at).getTime()),
  });
}

// ─── Dismissal POR DISPOSITIVO ───────────────────────────────────────────────
// Guardamos el id del último job que ESTE dispositivo cerró. El panel se muestra
// mientras el job más reciente del servidor sea distinto al cerrado aquí.
const DISMISSED_JOB_KEY = "force_sync_dismissed_job_id";

function loadDismissedJobId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(DISMISSED_JOB_KEY);
  } catch {
    return null;
  }
}
function saveDismissedJobId(id: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DISMISSED_JOB_KEY, id);
  } catch {
    // localStorage lleno / bloqueado — no es crítico.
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

// ─── Estado del sync A NIVEL DE MÓDULO ───────────────────────────────────────
// La ORQUESTACIÓN ya NO vive aquí: corre en el servidor como un job (ver
// lib/fitune/sync-job.ts + /api/sync/tick). Aquí solo: (1) encolamos el job, y
// (2) sondeamos su progreso para pintar la barra. Por eso el sync sobrevive
// cerrar/segundo-plano la app: el navegador ya no es el motor.
const SYNC_DONE_EVENT = "force-sync-done";
let syncRunning = false;
let lastFinish: { status: "success" | "error"; at: number } | null = null;

function readRunning(): boolean {
  return syncRunning;
}
function readLastFinish(): { status: "success" | "error"; at: number } | null {
  return lastFinish;
}

// ── Driver client-side: SOLO encola + sondea (la orquestación vive en el server)
// El botón crea el job (startBackgroundSync) y aquí sondeamos el row `sync_jobs`
// para pintar la barra. Como es estado del SERVIDOR, sobrevive navegar, cerrar y
// reabrir la app: al montar, resumeSyncPolling() se re-engancha al job activo.
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollingJobId: string | null = null;
let pollSupabase: ReturnType<typeof createClient> | null = null;

interface SyncJobRow {
  id: string;
  status: string;
  step: string;
  progress: number | null;
  phase: string | null;
  result: {
    clientes?: PartSummary | null;
    membresias?: PartSummary | null;
    reservas?: PartSummary | null;
    creditos?: PartSummary | null;
  } | null;
}

function capForStep(step: string, progress: number): number {
  if (step === "done") return 100;
  // tope suave para que el trickle creepee entre sondeos.
  return Math.min(98, progress + 14);
}

async function pollJobOnce(): Promise<void> {
  if (!pollSupabase) pollSupabase = createClient();
  const sb = pollSupabase;
  const sel = "id, status, step, progress, phase, result";
  const { data } = pollingJobId
    ? await sb.from("sync_jobs").select(sel).eq("id", pollingJobId).maybeSingle()
    : await sb
        .from("sync_jobs")
        .select(sel)
        .eq("status", "running")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
  const job = data as unknown as SyncJobRow | null;
  if (!job) {
    stopPolling();
    progClear();
    return;
  }
  pollingJobId = job.id;

  if (job.status === "running") {
    const p = job.progress ?? 0;
    progStage(p, capForStep(job.step, p), job.phase ?? "Sincronizando…");
    return;
  }

  // cancelled → cierre NEUTRAL: no es un fallo. Limpiamos la barra y avisamos con
  // un toast informativo, sin panel de resultados ni estado de error. Lo detectan
  // también los dispositivos pasivos que estaban sondeando la misma corrida.
  if (job.status === "cancelled") {
    toast("Sincronización cancelada");
    progClear();
    stopPolling();
    try {
      window.dispatchEvent(new CustomEvent(SYNC_DONE_EVENT));
    } catch {
      // sin CustomEvent — no es crítico.
    }
    return;
  }

  // done | error → publicar el job terminado (compartido) y cerrar el sondeo.
  // El panel se alimenta de aquí Y de fetchLatestFinishedJob (Realtime), así que
  // el dispositivo que corrió el sync lo ve al instante y los demás vía Realtime.
  setLatestJob({
    id: job.id,
    status: job.status === "error" ? "error" : "done",
    result: jobResultToSyncResult(job.result, Date.now()),
  });
  if (job.status === "error") {
    toast.error("La sincronización falló. Revisa el panel de resultados.");
    lastFinish = { status: "error", at: Date.now() };
  } else {
    lastFinish = { status: "success", at: Date.now() };
  }
  progFinish();
  stopPolling();
  setTimeout(() => progClear(), 900);
  try {
    window.dispatchEvent(new CustomEvent(SYNC_DONE_EVENT));
  } catch {
    // sin CustomEvent — no es crítico.
  }
}

function startPolling(jobId: string | null): void {
  if (jobId) pollingJobId = jobId;
  syncRunning = true;
  emitProgress();
  if (pollTimer != null) return;
  void pollJobOnce();
  pollTimer = setInterval(() => void pollJobOnce(), 2500);
}

function stopPolling(): void {
  syncRunning = false;
  if (pollTimer != null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  emitProgress();
}

/** Al montar: si hay un job corriendo, re-engancharse (sobrevive reabrir app). */
async function resumeSyncPolling(): Promise<void> {
  if (syncRunning || pollTimer != null) return;
  const sb = pollSupabase ?? (pollSupabase = createClient());
  const { data } = await sb
    .from("sync_jobs")
    .select("id")
    .eq("status", "running")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (data) startPolling((data as { id: string }).id);
}

/** Lo que dispara el botón: encola el job en el servidor y arranca el sondeo. */
async function triggerSync(): Promise<void> {
  if (syncRunning) return;
  syncRunning = true;
  progStage(4, 16, "Iniciando sincronización…");
  let jobId: string | null = null;
  try {
    const res = await startBackgroundSync();
    jobId = res.jobId;
  } catch {
    jobId = null;
  }
  if (!jobId) {
    toast.error("No se pudo iniciar la sincronización");
    syncRunning = false;
    progClear();
    return;
  }
  startPolling(jobId);
}

// ── Cancelación ──────────────────────────────────────────────────────────────
// Marca el job 'cancelled' en el servidor. No detenemos el sondeo aquí: dejamos
// que pollJobOnce lea el nuevo status y cierre en neutro (toast "cancelada" +
// barra a cero), igual que en cualquier dispositivo pasivo. `cancelling` es solo
// para el estado visual del botón mientras viaja la petición.
let cancelling = false;
function readCancelling(): boolean {
  return cancelling;
}
async function cancelSync(): Promise<void> {
  if (!syncRunning || cancelling) return;
  cancelling = true;
  // Congela la barra y relabela mientras el servidor confirma (cap=valor ⇒ sin trickle).
  progStage(progValue ?? 0, progValue ?? 0, "Cancelando…");
  try {
    await cancelBackgroundSync();
  } catch {
    toast.error("No se pudo cancelar");
    cancelling = false;
    emitProgress();
    return;
  }
  cancelling = false;
  // Poll inmediato para que la barra se limpie sin esperar el intervalo de 2.5s.
  void pollJobOnce();
}

export function SyncButton({ lastSync }: { lastSync: LastSyncInfo | null }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [local, setLocal] = useState<{ status: "success" | "error"; at: number } | null>(
    () => readLastFinish()
  );
  // Último job TERMINADO (compartido, del servidor) + el id que ESTE dispositivo
  // cerró. El panel se muestra mientras el job más reciente ≠ el cerrado aquí.
  const [job, setJob] = useState<FinishedJob | null>(() => readLatestJob());
  const [dismissedId, setDismissedId] = useState<string | null>(() => loadDismissedJobId());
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
    // Si hay un job de sync corriendo (lo arrancó otra sesión/dispositivo o quedó
    // de antes de cerrar la app), re-engancharse para mostrar la barra.
    void resumeSyncPolling();
    return () => {
      window.removeEventListener(SYNC_PROGRESS_EVENT, onProg);
      window.removeEventListener(SYNC_DONE_EVENT, onDone);
    };
  }, [router, startTransition]);
  const prog = readProgress();
  const running = readRunning() || isPending;
  const cancelling = readCancelling();

  // El panel se alimenta del último job TERMINADO del servidor (compartido). Nos
  // re-renderizamos cuando el módulo lo actualiza (evento in-page), leemos el
  // estado inicial del servidor al montar, y nos suscribimos a Realtime para
  // asomar el aviso EN VIVO en cuanto un job termina — aunque el sync haya corrido
  // solo (cron) sin que este navegador lo disparara.
  useEffect(() => {
    const onLatest = () => setJob(readLatestJob());
    window.addEventListener(LATEST_JOB_EVENT, onLatest);
    void fetchLatestFinishedJob();

    const sb = createClient();
    const channel = sb
      .channel("sync_jobs_finished")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "sync_jobs" },
        (payload) => {
          const status = (payload.new as { status?: string } | null)?.status;
          if (status === "done" || status === "error") {
            void fetchLatestFinishedJob();
            // Refrescar los datos de la página (lista de clientes/agenda) para que
            // el dispositivo pasivo no quede desfasado tras un sync automático.
            startTransition(() => router.refresh());
          }
        }
      )
      .subscribe();

    return () => {
      window.removeEventListener(LATEST_JOB_EVENT, onLatest);
      sb.removeChannel(channel);
    };
  }, [router, startTransition]);

  // El id de job cerrado es POR DISPOSITIVO (localStorage). Lo leemos al montar y
  // escuchamos 'storage' por si se cierra en otra pestaña del mismo navegador.
  useEffect(() => {
    const apply = () => setDismissedId(loadDismissedJobId());
    apply();
    window.addEventListener("storage", apply);
    return () => window.removeEventListener("storage", apply);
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
          onClick={() => void triggerSync()}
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
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
                {Math.round(prog.value)}%
              </span>
              {running && (
                <button
                  type="button"
                  onClick={() => void cancelSync()}
                  disabled={cancelling}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5",
                    "text-[11px] font-semibold text-destructive",
                    "transition-colors hover:bg-destructive/10 disabled:opacity-60",
                    "disabled:cursor-not-allowed"
                  )}
                >
                  <X className="h-3 w-3" />
                  {cancelling ? "Cancelando…" : "Cancelar"}
                </button>
              )}
            </div>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-500 ease-out"
              style={{ width: `${prog.value}%` }}
            />
          </div>
        </div>
      )}

      {job && job.id !== dismissedId && (
        <SyncResultPanel
          result={job.result}
          onClose={() => {
            // Cierre POR DISPOSITIVO: solo se oculta aquí; otros usuarios lo
            // siguen viendo, y el aviso reaparece en el próximo sync (id nuevo).
            saveDismissedJobId(job.id);
            setDismissedId(job.id);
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
