"use client";

/**
 * Agenda de clases — vista vertical mobile-first (próximos 7 días).
 * Cada día muestra su clase fija y los slots con ocupación (reservas/capacidad),
 * barra de "lleno" y, al tocar un slot, la lista de nombres.
 *
 * Los datos vienen del sync de reservas de FitTune (tabla `reservations`).
 */

import { useMemo, useState } from "react";
import { CalendarDays, Check, ChevronDown, History, Users2 } from "lucide-react";
import { SyncButton, type LastSyncInfo } from "@/components/clientes/sync-button";
import type { AgendaDay, AgendaSlot } from "@/lib/types";
import { AppHeader } from "@/components/app-header";
import { originLabel } from "@/lib/catalog";
import { cn } from "@/lib/utils";

export function AgendaClient({
  days,
  pastDays = [],
  lastSync,
}: {
  days: AgendaDay[];
  pastDays?: AgendaDay[];
  lastSync: LastSyncInfo | null;
}) {
  const [showPast, setShowPast] = useState(false);
  const totalSemana = useMemo(
    () => days.reduce((acc, d) => acc + d.totalReservados, 0),
    [days]
  );

  return (
    <div className="min-h-screen bg-background">
      <AppHeader />
      <main className="container mx-auto max-w-2xl px-4 pb-24 sm:px-6">
      {/* ── BARRA DE SYNC (misma posición que /clientes: bajo el header) ── */}
      <div className="flex justify-end pt-5 pb-3">
        <SyncButton lastSync={lastSync} />
      </div>

      {/* Hero */}
      <header className="mb-5">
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
      </header>

      <div className="space-y-3">
        {days.map((day) => (
          <DayCard key={day.fecha} day={day} />
        ))}
      </div>

      {/* ── Reservas pasadas (colapsable, solo días con reservas) ── */}
      {pastDays.length > 0 && (
        <div className="mt-6">
          <button
            type="button"
            onClick={() => setShowPast((v) => !v)}
            className="flex w-full items-center gap-2.5 rounded-2xl border border-border/70 bg-card px-4 py-3 text-left transition-colors hover:bg-muted/40"
            aria-expanded={showPast}
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <History className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-semibold text-foreground">Reservas pasadas</p>
              <p className="text-[12px] text-muted-foreground">
                {pastDays.length} {pastDays.length === 1 ? "día" : "días"} con reservas
              </p>
            </div>
            <ChevronDown
              className={cn(
                "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                showPast && "rotate-180"
              )}
            />
          </button>

          {showPast && (
            <div className="mt-3 space-y-3">
              {pastDays.map((day) => (
                <DayCard key={day.fecha} day={day} past />
              ))}
            </div>
          )}
        </div>
      )}
      </main>
    </div>
  );
}

function DayCard({ day, past = false }: { day: AgendaDay; past?: boolean }) {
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
                  <SlotRow slot={slot} fecha={day.fecha} />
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

function SlotRow({ slot, fecha }: { slot: AgendaSlot; fecha: string }) {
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
