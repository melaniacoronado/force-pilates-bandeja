"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { Bell, Moon, Sun, Wifi } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { ActionCard } from "@/components/bandeja/action-card";
import { NotificationBanner } from "@/components/bandeja/notification-banner";
import type { PendingActionRow } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Counts {
  cliente: number;
  membresia: number;
  reserva: number;
  total: number;
}

interface Props {
  initialActions: PendingActionRow[];
  initialCounts: Counts;
}

type Filter = "all" | "cliente" | "membresia" | "reserva";

export function BandejaClient({ initialActions, initialCounts }: Props) {
  const [actions, setActions] = useState<PendingActionRow[]>(initialActions);
  const [filter, setFilter] = useState<Filter>("all");

  // Realtime: suscribirse a cambios en pending_actions
  useEffect(() => {
    const supabase = createClient();

    const channel = supabase
      .channel("pending_actions_changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "pending_actions" },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const row = payload.new as PendingActionRow;
            if (row.status === "pending" || row.status === "fitune_pending") {
              setActions((prev) => [row, ...prev]);
            }
          } else if (payload.eventType === "UPDATE") {
            const row = payload.new as PendingActionRow;
            const isVisible =
              row.status === "pending" || row.status === "fitune_pending";
            setActions((prev) =>
              isVisible
                ? prev.some((a) => a.id === row.id)
                  ? prev.map((a) => (a.id === row.id ? row : a))
                  : [row, ...prev]
                : prev.filter((a) => a.id !== row.id)
            );
          } else if (payload.eventType === "DELETE") {
            const old = payload.old as PendingActionRow;
            setActions((prev) => prev.filter((a) => a.id !== old.id));
          }
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, []);

  const counts = useMemo<Counts>(() => {
    return actions.reduce(
      (acc, a) => {
        acc[a.type as keyof Counts] = (acc[a.type as keyof Counts] ?? 0) + 1;
        acc.total++;
        return acc;
      },
      { cliente: 0, membresia: 0, reserva: 0, total: 0 } as Counts
    );
  }, [actions]);

  const filtered = useMemo(
    () => (filter === "all" ? actions : actions.filter((a) => a.type === filter)),
    [actions, filter]
  );

  return (
    <div className="min-h-screen bg-background">
      {/* HEADER */}
      <header className="sticky top-0 z-20 border-b border-border bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/70">
        <div className="container mx-auto max-w-2xl px-4 sm:px-6">
          <div className="flex items-center justify-between h-14 sm:h-16">
            {/* Logo + Brand */}
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-full overflow-hidden bg-black ring-1 ring-border shrink-0">
                <Image
                  src="/logo_force.png"
                  alt="Force Pilates Studio"
                  width={36}
                  height={36}
                  priority
                  className="w-full h-full object-cover"
                />
              </div>
              <div>
                <div className="font-serif text-[18px] sm:text-[20px] text-primary leading-none tracking-widest">
                  FORCE
                </div>
                <div className="text-[9px] sm:text-[10px] uppercase tracking-[0.2em] text-muted-foreground leading-none mt-0.5">
                  Bandeja
                </div>
              </div>
            </div>

            {/* Right actions */}
            <div className="flex items-center gap-2">
              <ConnectionStatus />
              <ThemeToggle />
              <button
                className="relative w-9 h-9 rounded-xl border border-border text-muted-foreground hover:text-primary hover:bg-primary-tint hover:border-primary-soft grid place-items-center transition-all duration-200"
                title="Notificaciones"
              >
                <Bell className="w-4 h-4" />
                {counts.total > 0 && (
                  <span className="absolute -top-1 -right-1 bg-gold text-white text-[9px] font-bold w-[17px] h-[17px] rounded-full grid place-items-center border-2 border-background animate-scale-in">
                    {counts.total > 9 ? "9+" : counts.total}
                  </span>
                )}
              </button>
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-primary text-primary-foreground grid place-items-center font-semibold text-sm shrink-0">
                F
              </div>
            </div>
          </div>
        </div>
      </header>

      <main className="container mx-auto max-w-2xl px-4 sm:px-6 pb-16">
        {/* HERO */}
        <section className="pt-8 pb-6 sm:pt-10 sm:pb-8 animate-fade-slide-in">
          <h1 className="font-serif text-4xl sm:text-5xl leading-[1.05] text-foreground tracking-tight">
            Hola,{" "}
            <em className="text-primary not-italic font-serif italic">Fátima</em>
          </h1>
          <p className="mt-3 text-sm sm:text-base text-muted-foreground max-w-md leading-relaxed">
            {counts.total > 0 ? (
              <>
                Tienes{" "}
                <strong className="text-foreground font-semibold">
                  {counts.total}{" "}
                  {counts.total === 1 ? "acción pendiente" : "acciones pendientes"}
                </strong>{" "}
                por revisar y confirmar en FitTune.
              </>
            ) : (
              "Todo al día — no hay acciones pendientes."
            )}
          </p>
        </section>

        <NotificationBanner />

        {/* FILTER TABS */}
        <div
          className="sticky top-14 sm:top-16 z-10 -mx-4 sm:-mx-6 px-4 sm:px-6 py-2 bg-background/80 backdrop-blur-md"
          style={{ animationDelay: "60ms" }}
        >
          <nav className="flex gap-1 bg-card border border-border rounded-2xl p-1 shadow-sm">
            <FilterTab
              active={filter === "all"}
              onClick={() => setFilter("all")}
              label="Todos"
              count={counts.total}
            />
            <FilterTab
              active={filter === "cliente"}
              onClick={() => setFilter("cliente")}
              label="Clientes"
              count={counts.cliente}
              dot="bg-primary"
            />
            <FilterTab
              active={filter === "membresia"}
              onClick={() => setFilter("membresia")}
              label="Membresías"
              count={counts.membresia}
              dot="bg-gold"
            />
            <FilterTab
              active={filter === "reserva"}
              onClick={() => setFilter("reserva")}
              label="Reservas"
              count={counts.reserva}
              dot="bg-success"
            />
          </nav>
        </div>

        {/* FEED */}
        <div className="mt-4">
          {filtered.length === 0 ? (
            <EmptyState hasActions={actions.length > 0} />
          ) : (
            <div className="flex flex-col gap-3">
              {filtered.map((action, i) => (
                <div
                  key={action.id}
                  className="animate-fade-slide-in"
                  style={{ animationDelay: `${i * 50}ms` }}
                >
                  <ActionCard action={action} />
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Sub-components
// ──────────────────────────────────────────────────────────────────────────

function FilterTab({
  active,
  onClick,
  label,
  count,
  dot,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
  dot?: string;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl text-[12px] sm:text-[13px] font-medium transition-all duration-200",
        active
          ? "bg-primary text-primary-foreground shadow-sm"
          : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
      )}
    >
      {dot && !active && (
        <span className={cn("w-1.5 h-1.5 rounded-full flex-shrink-0", dot)} />
      )}
      <span className="truncate">{label}</span>
      {count > 0 && (
        <span
          className={cn(
            "min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold tabular-nums grid place-items-center flex-shrink-0",
            active ? "bg-white/20 text-white" : "bg-muted text-muted-foreground"
          )}
        >
          {count}
        </span>
      )}
    </button>
  );
}

function EmptyState({ hasActions }: { hasActions: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center animate-fade-slide-in">
      <div className="w-16 h-16 rounded-2xl bg-primary-soft dark:bg-primary-soft grid place-items-center mb-4">
        <span className="font-serif italic text-3xl text-primary leading-none select-none">∅</span>
      </div>
      <p className="text-sm text-muted-foreground max-w-[200px] leading-relaxed">
        {hasActions
          ? "No hay acciones de este tipo."
          : "Sin acciones pendientes. Estás al día."}
      </p>
    </div>
  );
}

function ConnectionStatus() {
  return (
    <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-success/8 dark:bg-success/10">
      <Wifi className="w-3 h-3 text-success" />
      <span className="text-[11px] text-success font-medium">Conectado</span>
    </div>
  );
}

function ThemeToggle() {
  const [isDark, setIsDark] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    setIsDark(document.documentElement.classList.contains("dark"));
  }, []);

  function toggle() {
    const next = !isDark;
    setIsDark(next);
    if (next) {
      document.documentElement.classList.add("dark");
      localStorage.setItem("theme", "dark");
    } else {
      document.documentElement.classList.remove("dark");
      localStorage.setItem("theme", "light");
    }
  }

  if (!mounted) {
    return <div className="w-9 h-9" />;
  }

  return (
    <button
      onClick={toggle}
      className="w-9 h-9 rounded-xl border border-border text-muted-foreground hover:text-primary hover:bg-primary-tint hover:border-primary-soft grid place-items-center transition-all duration-200"
      title={isDark ? "Modo claro" : "Modo oscuro"}
    >
      {isDark ? (
        <Sun className="w-4 h-4 transition-transform duration-300" />
      ) : (
        <Moon className="w-4 h-4 transition-transform duration-300" />
      )}
    </button>
  );
}
