"use client";

/**
 * Agenda de clases — vista vertical mobile-first (próximos 14 días + pasadas).
 * Cada día muestra su clase fija y los slots con ocupación (reservas/capacidad),
 * barra de "lleno" y, al tocar un slot, la lista de nombres.
 *
 * Los datos de reservas vienen del sync de FitTune (tabla `reservations`).
 * El COACH de cada horario es dato propio de la app (tablas `coaches` /
 * `slot_coaches`): se asigna por slot (fecha+hora) desde un dropdown y se
 * administra el roster con el botón "Coaches". Ver actions.ts y la migración
 * 20260613_class_coaches.sql.
 */

import { useEffect, useMemo, useState, useTransition } from "react";
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GraduationCap,
  History,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  Users2,
} from "lucide-react";
import { toast } from "sonner";
import { SyncButton, type LastSyncInfo } from "@/components/clientes/sync-button";
import type { AgendaDay, AgendaSlot, Coach } from "@/lib/types";
import { AppHeader } from "@/components/app-header";
import { IS_DEMO } from "@/lib/demo";
import { originLabel, inferClassByWeekday } from "@/lib/catalog";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  setSlotCoach,
  createCoach,
  renameCoach,
  archiveCoach,
  getCoachClasses,
  type CoachClassRow,
} from "./actions";

/** Override local de la coach de un slot (feedback inmediato sin esperar refetch). */
type CoachValue = { id: string | null; nombre: string | null };

export function AgendaClient({
  days,
  pastDays = [],
  lastSync,
  coaches: initialCoaches,
  userMenu,
}: {
  days: AgendaDay[];
  pastDays?: AgendaDay[];
  lastSync: LastSyncInfo | null;
  coaches: Coach[];
  userMenu?: React.ReactNode;
}) {
  // Día pasado abierto en el sheet de historial (null = cerrado).
  const [pastFecha, setPastFecha] = useState<string | null>(null);
  const [managerOpen, setManagerOpen] = useState(false);

  const selectedPastDay = useMemo(
    () => (pastFecha ? pastDays.find((d) => d.fecha === pastFecha) ?? null : null),
    [pastFecha, pastDays]
  );

  // Roster local (el modal lo edita y se refleja al instante en los dropdowns).
  const [coaches, setCoaches] = useState<Coach[]>(initialCoaches);
  useEffect(() => setCoaches(initialCoaches), [initialCoaches]);

  // Overrides de asignación por `${fecha}|${hora}` — optimista sobre el server.
  const [overrides, setOverrides] = useState<Record<string, CoachValue>>({});
  const setOverride = (key: string, val: CoachValue) =>
    setOverrides((prev) => ({ ...prev, [key]: val }));

  const totalSemana = useMemo(
    () => days.reduce((acc, d) => acc + d.totalReservados, 0),
    [days]
  );

  return (
    <div className="min-h-screen bg-background">
      <AppHeader userMenu={userMenu} />
      <main className="container mx-auto max-w-2xl px-4 pb-24 sm:px-6">
        {/* ── BARRA DE SYNC (misma posición que /clientes: bajo el header) ── */}
        <div className="flex justify-end pt-5 pb-3">
          {!IS_DEMO && <SyncButton lastSync={lastSync} />}
        </div>

        {/* Hero */}
        <header className="mb-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <CalendarDays className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-[22px] font-bold leading-tight tracking-tight text-foreground">
                Agenda
              </h1>
              <p className="text-[12.5px] text-muted-foreground">
                Próximos {days.length} días · {totalSemana} reservas
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setManagerOpen(true)}
            className="flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-[12.5px] font-semibold text-foreground/80 transition-colors hover:bg-muted/50"
          >
            <GraduationCap className="h-3.5 w-3.5 text-primary" />
            Coaches
          </button>
        </header>

        {/* ── Historial: tira horizontal de días pasados (no empuja la agenda) ── */}
        {pastDays.length > 0 && (
          <div className="mb-5">
            <div className="mb-2 flex items-center gap-1.5">
              <History className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-[12.5px] font-semibold text-muted-foreground">
                Historial
              </span>
              <span className="text-[11.5px] text-muted-foreground/70">
                · {pastDays.length} {pastDays.length === 1 ? "día" : "días"}
              </span>
            </div>
            <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1 pr-1">
              {pastDays.map((day) => (
                <PastPill
                  key={day.fecha}
                  day={day}
                  onClick={() => setPastFecha(day.fecha)}
                />
              ))}
            </div>
          </div>
        )}

        <div className="space-y-3">
          {days.map((day) => (
            <DayCard
              key={day.fecha}
              day={day}
              coaches={coaches}
              overrides={overrides}
              setOverride={setOverride}
            />
          ))}
        </div>

      </main>

      {/* ── Sheet de historial: muestra un día pasado sin sacar de la agenda ── */}
      <PastSheet
        pastDays={pastDays}
        selectedDay={selectedPastDay}
        selectedFecha={pastFecha}
        onSelect={setPastFecha}
        onClose={() => setPastFecha(null)}
        coaches={coaches}
        overrides={overrides}
        setOverride={setOverride}
      />

      <CoachesManager
        open={managerOpen}
        onOpenChange={setManagerOpen}
        coaches={coaches}
        setCoaches={setCoaches}
      />
    </div>
  );
}

/** Pill compacta de un día pasado para la tira de historial. */
function PastPill({ day, onClick }: { day: AgendaDay; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex shrink-0 flex-col items-start gap-0.5 rounded-xl border border-border/70 bg-card px-3 py-2 text-left transition-all hover:bg-muted/50 active:scale-[0.97]"
    >
      <span className="text-[13px] font-bold leading-tight tracking-tight text-foreground">
        {day.diaLabel}
      </span>
      <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
        {day.cerrado ? (
          "Descanso"
        ) : (
          <>
            <Users2 className="h-3 w-3" />
            {day.totalReservados}
          </>
        )}
      </span>
    </button>
  );
}

/**
 * Sheet del historial. Mantiene el foco en la agenda actual (vive en una capa
 * por encima) y permite saltar entre días pasados con la misma tira de pills.
 */
function PastSheet({
  pastDays,
  selectedDay,
  selectedFecha,
  onSelect,
  onClose,
  coaches,
  overrides,
  setOverride,
}: {
  pastDays: AgendaDay[];
  selectedDay: AgendaDay | null;
  selectedFecha: string | null;
  onSelect: (fecha: string) => void;
  onClose: () => void;
  coaches: Coach[];
  overrides: Record<string, CoachValue>;
  setOverride: (key: string, val: CoachValue) => void;
}) {
  return (
    <Dialog open={selectedDay !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] gap-3 overflow-y-auto p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[17px]">
            <History className="h-4 w-4 text-muted-foreground" />
            Reservas pasadas
          </DialogTitle>
          <DialogDescription>Toca un día para revisarlo.</DialogDescription>
        </DialogHeader>

        {/* Tira de días dentro del sheet para cambiar sin cerrarlo. */}
        <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {pastDays.map((day) => {
            const active = day.fecha === selectedFecha;
            return (
              <button
                key={day.fecha}
                type="button"
                onClick={() => onSelect(day.fecha)}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-semibold transition-colors",
                  active
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-border/70 bg-card text-foreground/70 hover:bg-muted/50"
                )}
              >
                {day.diaLabel}
                {!day.cerrado && (
                  <span className="text-[11px] font-normal opacity-70">
                    · {day.totalReservados}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {selectedDay && (
          <DayCard
            day={selectedDay}
            coaches={coaches}
            overrides={overrides}
            setOverride={setOverride}
            past
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DayCard({
  day,
  coaches,
  overrides,
  setOverride,
  past = false,
}: {
  day: AgendaDay;
  coaches: Coach[];
  overrides: Record<string, CoachValue>;
  setOverride: (key: string, val: CoachValue) => void;
  past?: boolean;
}) {
  const isToday = day.diaLabel === "Hoy" && !past;
  return (
    <section
      className={cn(
        "overflow-hidden rounded-2xl border bg-card",
        isToday
          ? "border-primary/40 ring-1 ring-primary/20"
          : past
            ? "border-border/50 opacity-90"
            : "border-border/70"
      )}
    >
      {/* Encabezado del día */}
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <span
              className={cn(
                "text-[15px] font-bold tracking-tight",
                isToday ? "text-primary" : "text-foreground"
              )}
            >
              {day.diaLabel}
            </span>
            {!isToday && (
              <span className="truncate text-[12px] text-muted-foreground">
                {day.weekdayName}
              </span>
            )}
          </div>
          <p className="truncate text-[13px] font-medium text-foreground/80">
            {day.cerrado ? "Descanso · sin clases" : day.clase}
          </p>
        </div>
        {!day.cerrado && (
          <div className="flex shrink-0 items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[12px] font-semibold text-muted-foreground">
            <Users2 className="h-3.5 w-3.5" />
            {day.totalReservados}
          </div>
        )}
      </div>

      {/* Slots */}
      {!day.cerrado && (
        <div className="divide-y divide-border/50 border-t border-border/50">
          {day.slots.length === 0 ? (
            <p className="px-4 py-3 text-[12.5px] text-muted-foreground">
              Sin horarios configurados para este día.
            </p>
          ) : (
            day.slots.map((slot, i) => {
              // Separador "BREAK" entre la tanda de la mañana (≤12h) y la de la
              // tarde (≥12h): Force abre 7-10am y 4-8pm, con hueco al mediodía.
              const prev = i > 0 ? day.slots[i - 1] : null;
              const showBreak =
                prev !== null &&
                Number(prev.hora.split(":")[0]) < 12 &&
                Number(slot.hora.split(":")[0]) >= 12;
              return (
                <div key={slot.hora}>
                  {showBreak && <BreakDivider />}
                  <SlotRow
                    slot={slot}
                    fecha={day.fecha}
                    coaches={coaches}
                    overrides={overrides}
                    setOverride={setOverride}
                  />
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}

/** Separador visual entre la tanda de la mañana y la de la tarde. */
function BreakDivider() {
  return (
    <div className="flex items-center gap-2.5 px-4 py-1.5">
      <span className="h-px flex-1 bg-border/70" />
      <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground/70">
        Break
      </span>
      <span className="h-px flex-1 bg-border/70" />
    </div>
  );
}

/** Devuelve el tono de la ocupación según el ratio reservados/capacidad. */
function fillTone(reservados: number, capacidad: number) {
  if (reservados <= 0) return { bar: "bg-border", text: "text-muted-foreground", label: "Vacío" };
  const ratio = reservados / Math.max(1, capacidad);
  if (ratio >= 1) return { bar: "bg-success", text: "text-success", label: "¡Lleno!" };
  if (ratio >= 0.7) return { bar: "bg-gold", text: "text-gold", label: "Llenándose" };
  return { bar: "bg-primary", text: "text-primary", label: "" };
}

function SlotRow({
  slot,
  fecha,
  coaches,
  overrides,
  setOverride,
}: {
  slot: AgendaSlot;
  fecha: string;
  coaches: Coach[];
  overrides: Record<string, CoachValue>;
  setOverride: (key: string, val: CoachValue) => void;
}) {
  const [open, setOpen] = useState(false);
  const tone = fillTone(slot.reservados, slot.capacidad);
  const pct = Math.min(100, Math.round((slot.reservados / Math.max(1, slot.capacidad)) * 100));
  const hasPeople = slot.personas.length > 0;
  const overflow = slot.reservados > slot.capacidad;

  return (
    <div className="px-4">
      <button
        type="button"
        onClick={() => hasPeople && setOpen((v) => !v)}
        className={cn(
          "flex w-full items-center gap-3 py-2.5 text-left",
          hasPeople ? "cursor-pointer" : "cursor-default"
        )}
        aria-expanded={open}
      >
        {/* Hora */}
        <span className="w-12 shrink-0 text-[13px] font-semibold tabular-nums text-foreground">
          {slot.hora}
        </span>

        {/* Barra de lleno */}
        <div className="min-w-0 flex-1">
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full transition-all", tone.bar)}
              style={{ width: `${Math.max(slot.reservados > 0 ? 6 : 0, pct)}%` }}
            />
          </div>
        </div>

        {/* Conteo */}
        <span
          className={cn(
            "w-14 shrink-0 text-right text-[13px] font-bold tabular-nums",
            tone.text
          )}
        >
          {slot.reservados}/{slot.capacidad}
          {overflow && <span className="text-gold">!</span>}
        </span>

        {/* Chevron solo si hay gente */}
        <ChevronDown
          className={cn(
            "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
            !hasPeople && "opacity-0",
            open && "rotate-180"
          )}
        />
      </button>

      {/* Coach del slot (dropdown editable) */}
      <div className="pb-2 pl-12">
        <CoachSelect
          fecha={fecha}
          hora={slot.hora}
          coaches={coaches}
          value={overrides[`${fecha}|${slot.hora}`] ?? { id: slot.coachId, nombre: slot.coachNombre }}
          onAssigned={(val) => setOverride(`${fecha}|${slot.hora}`, val)}
        />
      </div>

      {/* Lista de nombres */}
      {open && hasPeople && (
        <ul className="mb-2.5 ml-12 space-y-1 border-l border-border/60 pl-3">
          {slot.personas.map((p, i) => (
            <li
              key={`${p.nombre}-${i}`}
              className="flex items-center gap-2 text-[13px]"
            >
              <span
                className={cn(
                  "flex h-4 w-4 shrink-0 items-center justify-center rounded-full",
                  p.cancelada
                    ? "bg-destructive/15 text-destructive"
                    : p.asistio
                      ? "bg-success/20 text-success"
                      : "bg-muted text-muted-foreground"
                )}
              >
                {p.asistio && !p.cancelada ? (
                  <Check className="h-2.5 w-2.5" />
                ) : (
                  <span className="block h-1.5 w-1.5 rounded-full bg-current" />
                )}
              </span>
              <span
                className={cn(
                  "truncate",
                  p.cancelada
                    ? "text-muted-foreground line-through"
                    : "text-foreground"
                )}
              >
                {p.nombre}
              </span>
              {originLabel(p.origen) && (
                <span className="ml-auto shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {originLabel(p.origen)}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Dropdown (select nativo, robusto en iOS PWA) para asignar la coach de un slot.
 * Optimista: pinta el cambio al instante y revierte con toast si el server falla.
 */
function CoachSelect({
  fecha,
  hora,
  coaches,
  value,
  onAssigned,
}: {
  fecha: string;
  hora: string;
  coaches: Coach[];
  value: CoachValue;
  onAssigned: (val: CoachValue) => void;
}) {
  const [pending, startTransition] = useTransition();
  const assigned = value.id !== null;

  // Si la coach asignada está archivada (no está en el roster activo), la
  // agregamos como opción extra para que el nombre siga apareciendo.
  const options = useMemo(() => {
    const list = [...coaches];
    if (value.id && !list.some((c) => c.id === value.id)) {
      list.push({ id: value.id, nombre: value.nombre ?? "—", activo: false });
    }
    return list;
  }, [coaches, value.id, value.nombre]);

  function handleChange(nextId: string) {
    const id = nextId || null;
    const prev = value;
    const nombre = id ? options.find((c) => c.id === id)?.nombre ?? null : null;
    onAssigned({ id, nombre }); // optimista
    startTransition(async () => {
      const res = await setSlotCoach(fecha, hora, id);
      if (!res.ok) {
        onAssigned(prev); // revertir
        toast.error(res.error ?? "No se pudo guardar la coach.");
      }
    });
  }

  return (
    <div className="flex items-center gap-1.5">
      <GraduationCap
        className={cn(
          "h-3.5 w-3.5 shrink-0",
          assigned ? "text-primary" : "text-muted-foreground/60"
        )}
      />
      <div className="relative inline-flex items-center">
        <select
          value={value.id ?? ""}
          disabled={pending}
          onChange={(e) => handleChange(e.target.value)}
          aria-label={`Coach de las ${hora}`}
          className={cn(
            "max-w-[180px] truncate rounded-full border py-1 pl-2.5 pr-6 text-[12px] font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60",
            assigned
              ? "border-primary/30 bg-primary/10 text-primary"
              : "border-dashed border-border bg-transparent text-muted-foreground"
          )}
        >
          <option value="">Asignar coach…</option>
          {options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nombre}
              {c.activo === false ? " (archivada)" : ""}
            </option>
          ))}
        </select>
        {pending ? (
          <Loader2 className="pointer-events-none absolute right-1.5 h-3 w-3 animate-spin text-current opacity-70" />
        ) : (
          <ChevronDown className="pointer-events-none absolute right-1.5 h-3 w-3 text-current opacity-60" />
        )}
      </div>
    </div>
  );
}

/**
 * Modal para administrar el roster: agregar, renombrar y archivar coaches.
 * Edita el estado local `coaches` al instante (los dropdowns lo reflejan).
 */
function CoachesManager({
  open,
  onOpenChange,
  coaches,
  setCoaches,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  coaches: Coach[];
  setCoaches: React.Dispatch<React.SetStateAction<Coach[]>>;
}) {
  const [nuevo, setNuevo] = useState("");
  const [pending, startTransition] = useTransition();
  const [editId, setEditId] = useState<string | null>(null);
  const [editNombre, setEditNombre] = useState("");
  // Coach cuyo desglose por mes está abierto (una a la vez).
  const [expandedId, setExpandedId] = useState<string | null>(null);

  function handleAdd() {
    const nombre = nuevo.trim();
    if (!nombre) return;
    startTransition(async () => {
      const res = await createCoach(nombre);
      if (!res.ok || !res.coach) {
        toast.error(res.error ?? "No se pudo agregar.");
        return;
      }
      setCoaches((prev) =>
        prev.some((c) => c.id === res.coach!.id)
          ? prev
          : [...prev, res.coach!].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"))
      );
      setNuevo("");
    });
  }

  function handleRename(id: string) {
    const nombre = editNombre.trim();
    if (!nombre) {
      setEditId(null);
      return;
    }
    startTransition(async () => {
      const res = await renameCoach(id, nombre);
      if (!res.ok) {
        toast.error(res.error ?? "No se pudo renombrar.");
        return;
      }
      setCoaches((prev) =>
        prev
          .map((c) => (c.id === id ? { ...c, nombre } : c))
          .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"))
      );
      setEditId(null);
    });
  }

  function handleArchive(id: string, nombre: string) {
    if (!confirm(`¿Archivar a ${nombre}? Se quita del menú; las clases ya asignadas la conservan.`)) {
      return;
    }
    startTransition(async () => {
      const res = await archiveCoach(id);
      if (!res.ok) {
        toast.error(res.error ?? "No se pudo archivar.");
        return;
      }
      setCoaches((prev) => prev.filter((c) => c.id !== id));
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md gap-3 rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[17px]">
            <GraduationCap className="h-4 w-4 text-primary" />
            Coaches
          </DialogTitle>
          <DialogDescription className="text-[12.5px]">
            Tu lista de coaches. Asígnalas a cada horario desde la agenda.
          </DialogDescription>
        </DialogHeader>

        {/* Lista */}
        <div className="max-h-[46vh] space-y-1.5 overflow-y-auto pr-1">
          {coaches.length === 0 ? (
            <p className="py-4 text-center text-[13px] text-muted-foreground">
              Aún no tienes coaches. Agrega la primera abajo.
            </p>
          ) : (
            coaches.map((c) => {
              const expanded = expandedId === c.id;
              return (
                <div
                  key={c.id}
                  className={cn(
                    "rounded-xl border bg-card",
                    expanded ? "border-primary/30" : "border-border/70"
                  )}
                >
                  <div className="flex items-center gap-2 px-3 py-2">
                    {editId === c.id ? (
                      <>
                        <input
                          autoFocus
                          value={editNombre}
                          onChange={(e) => setEditNombre(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleRename(c.id);
                            if (e.key === "Escape") setEditId(null);
                          }}
                          className="form-input flex-1 py-1.5 text-[13px]"
                        />
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => handleRename(c.id)}
                          className="shrink-0 rounded-lg bg-primary px-2.5 py-1.5 text-[12px] font-semibold text-primary-foreground disabled:opacity-60"
                        >
                          Guardar
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedId((prev) => (prev === c.id ? null : c.id))
                          }
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          aria-expanded={expanded}
                        >
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[12px] font-bold text-primary">
                            {c.nombre.slice(0, 1).toUpperCase()}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-foreground">
                            {c.nombre}
                          </span>
                          <ChevronDown
                            className={cn(
                              "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                              expanded && "rotate-180"
                            )}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditId(c.id);
                            setEditNombre(c.nombre);
                          }}
                          className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          aria-label={`Renombrar ${c.nombre}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => handleArchive(c.id, c.nombre)}
                          className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-60"
                          aria-label={`Archivar ${c.nombre}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>

                  {expanded && editId !== c.id && (
                    <CoachReport coachId={c.id} />
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Agregar */}
        <div className="flex items-center gap-2 border-t border-border/60 pt-3">
          <input
            value={nuevo}
            onChange={(e) => setNuevo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleAdd();
            }}
            placeholder="Nombre de la coach…"
            className="form-input flex-1"
          />
          <button
            type="button"
            disabled={pending || !nuevo.trim()}
            onClick={handleAdd}
            className="flex shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2.5 text-[13px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Agregar
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Capitaliza la primera letra (para etiquetas de mes/día de Intl). */
function capFirst(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** "junio de 2026" → "Junio 2026". */
function monthLabel(year: number, month: number): string {
  const d = new Date(year, month - 1, 1);
  const s = d.toLocaleDateString("es-MX", { month: "long", year: "numeric" });
  return capFirst(s.replace(" de ", " "));
}

/** "2026-06-16" → "Lun 16". */
function dayLabel(fecha: string): string {
  const [y, m, d] = fecha.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const wd = dt.toLocaleDateString("es-MX", { weekday: "short" }).replace(".", "");
  return `${capFirst(wd)} ${d}`;
}

/**
 * Desglose por mes de las clases que dio una coach. Vive dentro del modal
 * Coaches (al expandir una coach). Navega de mes en mes con ← →. La clase se
 * infiere del día de la semana (WEEKLY_SCHEDULE), igual que en la agenda.
 */
function CoachReport({ coachId }: { coachId: string }) {
  const now = new Date();
  const [cursor, setCursor] = useState({
    year: now.getFullYear(),
    month: now.getMonth() + 1, // 1–12
  });
  const [rows, setRows] = useState<CoachClassRow[]>([]);
  const [loading, setLoading] = useState(true);
  const totalAsistieron = rows.reduce((acc, r) => acc + r.asistieron, 0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getCoachClasses(coachId, cursor.year, cursor.month)
      .then((data) => {
        if (active) setRows(data);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [coachId, cursor.year, cursor.month]);

  function shiftMonth(delta: number) {
    setCursor((prev) => {
      const m0 = prev.month - 1 + delta; // 0-based
      const year = prev.year + Math.floor(m0 / 12);
      const month = ((m0 % 12) + 12) % 12 + 1;
      return { year, month };
    });
  }

  return (
    <div className="border-t border-border/60 px-3 py-3">
      {/* Navegación de mes */}
      <div className="mb-2.5 flex items-center justify-between">
        <button
          type="button"
          onClick={() => shiftMonth(-1)}
          className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label="Mes anterior"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="text-[13px] font-semibold text-foreground">
          {monthLabel(cursor.year, cursor.month)}
        </span>
        <button
          type="button"
          onClick={() => shiftMonth(1)}
          className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label="Mes siguiente"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-4 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      ) : rows.length === 0 ? (
        <p className="py-3 text-center text-[12.5px] text-muted-foreground">
          Sin clases registradas este mes.
        </p>
      ) : (
        <>
          <p className="mb-2 text-[12.5px] font-semibold text-primary">
            {rows.length} {rows.length === 1 ? "clase" : "clases"}
            <span className="text-muted-foreground">
              {" · "}
              {totalAsistieron} {totalAsistieron === 1 ? "asistente" : "asistentes"}
            </span>
          </p>
          <ul className="space-y-1">
            {rows.map((r) => {
              const clase = inferClassByWeekday(r.fecha);
              return (
                <li
                  key={`${r.fecha}-${r.hora}`}
                  className="flex items-center gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-[12.5px]"
                >
                  <span className="w-14 shrink-0 font-semibold tabular-nums text-foreground">
                    {dayLabel(r.fecha)}
                  </span>
                  <span className="w-11 shrink-0 tabular-nums text-muted-foreground">
                    {r.hora}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-foreground/80">
                    {clase ?? "—"}
                  </span>
                  <span
                    className="flex shrink-0 items-center gap-1 rounded-full bg-success/10 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-success"
                    title="Asistieron (sin canceladas ni faltantes)"
                  >
                    <Check className="h-3 w-3" />
                    {r.asistieron}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
