"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import {
  Bell,
  Moon,
  Sun,
  Users,
  CreditCard,
  CalendarDays,
  LayoutGrid,
  Zap,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { ActionCard } from "@/components/bandeja/action-card";
import { NotificationBanner } from "@/components/bandeja/notification-banner";
import { SwipeHint } from "@/components/bandeja/swipe-hint";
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

const TABS: {
  key: Filter;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  countKey: keyof Counts;
  color: string;
}[] = [
  { key: "all",       label: "Todos",      shortLabel: "Todos",   icon: LayoutGrid,   countKey: "total",    color: "text-foreground" },
  { key: "cliente",   label: "Clientes",   shortLabel: "Clientes",icon: Users,        countKey: "cliente",  color: "text-primary" },
  { key: "membresia", label: "Membresías", shortLabel: "Membresías", icon: CreditCard, countKey: "membresia",color: "text-gold" },
  { key: "reserva",   label: "Reservas",   shortLabel: "Reservas",icon: CalendarDays, countKey: "reserva",  color: "text-success" },
];

export function BandejaClient({ initialActions }: Props) {
  const [actions, setActions] = useState<PendingActionRow[]>(initialActions);
  const [filter, setFilter] = useState<Filter>("all");
  // ID de la acción que vino destacada desde una notif push — se setea
  // por query param ?action= o por postMessage del Service Worker.
  // Cuando está activo, la card correspondiente recibe ring dorado y se
  // hace scrollIntoView. Se limpia solo después de ~2.5s.
  const [highlightId, setHighlightId] = useState<string | null>(null);

  // Cliente Supabase estable para todo el ciclo de vida del componente.
  // useRef garantiza que el canal de Realtime y los refetches usen la
  // misma instancia (evita doble suscripción / fugas en HMR).
  const supabaseRef = useRef<ReturnType<typeof createClient> | null>(null);
  if (supabaseRef.current === null) {
    supabaseRef.current = createClient();
  }

  // Refetch completo desde Supabase. Se dispara cuando:
  // - La pestaña vuelve a estar visible (iOS suspende websockets en background → Realtime pierde eventos).
  // - El Service Worker postMessagea {type: 'refresh'} tras notificationclick.
  // - El window dispara 'focus' (cubre desktop cuando vuelves a la ventana).
  const refetchActions = useCallback(async () => {
    const supabase = supabaseRef.current;
    if (!supabase) return;
    const { data, error } = await supabase
      .from("pending_actions")
      .select("*")
      .in("status", ["pending", "fitune_pending"])
      .order("created_at", { ascending: false });
    if (error) {
      console.warn("[bandeja] refetch error", error.message);
      return;
    }
    setActions((data ?? []) as PendingActionRow[]);
  }, []);

  // Realtime: INSERT / UPDATE / DELETE de pending_actions.
  useEffect(() => {
    const supabase = supabaseRef.current!;
    const channel = supabase
      .channel("pending_actions_changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "pending_actions" }, (payload) => {
        if (payload.eventType === "INSERT") {
          const row = payload.new as PendingActionRow;
          if (row.status === "pending" || row.status === "fitune_pending") {
            setActions((prev) =>
              prev.some((a) => a.id === row.id) ? prev : [row, ...prev]
            );
          }
        } else if (payload.eventType === "UPDATE") {
          const row = payload.new as PendingActionRow;
          const visible = row.status === "pending" || row.status === "fitune_pending";
          setActions((prev) =>
            visible
              ? prev.some((a) => a.id === row.id)
                ? prev.map((a) => (a.id === row.id ? row : a))
                : [row, ...prev]
              : prev.filter((a) => a.id !== row.id)
          );
        } else if (payload.eventType === "DELETE") {
          const old = payload.old as PendingActionRow;
          setActions((prev) => prev.filter((a) => a.id !== old.id));
        }
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);

  // Refresh manual cuando la app vuelve a foreground o llega un postMessage del SW.
  // Necesario porque iOS Safari suspende websockets en background y Realtime no
  // reproduce eventos perdidos al reconectar — sin esto, abrir desde la notif push
  // muestra el estado viejo y la nueva acción no aparece hasta que se cierra y
  // reabre la app.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void refetchActions();
      }
    };
    const onFocus = () => {
      void refetchActions();
    };
    const onSwMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === "refresh") {
        void refetchActions();
        // Si la notif venía de una acción específica, marcarla para
        // scroll + highlight. Se asegura el filter "all" para que la card
        // sea visible aunque Fátima haya cambiado de tab antes.
        if (typeof event.data.actionId === "string" && event.data.actionId) {
          setFilter("all");
          setHighlightId(event.data.actionId);
        }
      }
    };

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", onSwMessage);
    }
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", onSwMessage);
      }
    };
  }, [refetchActions]);

  // Lee ?action=<id> al cargar la página (caso "tap a la notif abrió una
  // nueva pestaña"). Después limpia el query param para que recargar manualmente
  // no re-trigee el highlight.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("action");
    if (!fromUrl) return;

    setFilter("all");
    setHighlightId(fromUrl);

    // Limpia el query param sin disparar navegación.
    params.delete("action");
    const cleanUrl =
      window.location.pathname +
      (params.toString() ? `?${params.toString()}` : "") +
      window.location.hash;
    window.history.replaceState(null, "", cleanUrl);
  }, []);

  // Cuando highlightId cambia (y existe en el listado), scrollear a la card
  // y limpiar el flag después de 2.5s para que el ring dorado desaparezca solo.
  useEffect(() => {
    if (!highlightId) return;
    if (!actions.some((a) => a.id === highlightId)) return;

    // requestAnimationFrame asegura que el DOM ya pintó el nuevo state.
    const raf = requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-action-id="${CSS.escape(highlightId)}"]`
      );
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });

    const timeout = window.setTimeout(() => setHighlightId(null), 2500);

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timeout);
    };
  }, [highlightId, actions]);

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
      {/* ── HEADER ─────────────────────────────────────────────── */}
      <header className="sticky top-0 z-20 border-b border-border/60 bg-background/85 backdrop-blur-xl">
        <div className="mx-auto max-w-2xl px-4 sm:px-6">
          <div className="flex items-center justify-between h-14 sm:h-16">

            {/* Logo */}
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full overflow-hidden bg-black ring-2 ring-primary/20 shrink-0">
                <Image src="/logo_force.png" alt="Force" width={32} height={32} priority className="w-full h-full object-cover" />
              </div>
              <span className="text-[17px] font-800 tracking-[-0.01em] text-foreground">
                Force <span className="text-primary font-semibold">Studio</span>
              </span>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-1.5">
              {/* Bot status — solo sm+ */}
              <div className="hidden sm:flex items-center gap-1.5 mr-1 px-2.5 py-1 rounded-full bg-success/10 border border-success/20">
                <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
                <span className="text-[11px] font-semibold text-success tracking-tight">Bot activo</span>
              </div>

              <ThemeToggle />

              {/* Bell */}
              <button
                className="relative w-9 h-9 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted/60 grid place-items-center transition-all duration-150"
                title="Notificaciones"
              >
                <Bell className="w-[17px] h-[17px]" />
                {counts.total > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 bg-gold text-white text-[9px] font-bold min-w-[16px] h-[16px] px-0.5 rounded-full grid place-items-center border-2 border-background animate-scale-in leading-none">
                    {counts.total > 9 ? "9+" : counts.total}
                  </span>
                )}
              </button>

              {/* Avatar */}
              <div className="w-8 h-8 rounded-full bg-primary text-primary-foreground grid place-items-center font-bold text-[13px] shrink-0 ml-0.5">
                F
              </div>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 sm:px-6 pb-20">

        {/* ── HERO ───────────────────────────────────────────────── */}
        <section className="pt-7 pb-5 animate-fade-slide-in">
          <p className="text-[13px] font-semibold text-muted-foreground tracking-wide uppercase mb-1">
            Hola, Fátima 👋
          </p>
          <h1 className="text-[28px] sm:text-[34px] font-extrabold tracking-[-0.02em] text-foreground leading-tight">
            {counts.total > 0 ? (
              <>
                Tienes{" "}
                <span className="text-primary">
                  {counts.total} {counts.total === 1 ? "acción" : "acciones"}
                </span>{" "}
                pendientes
              </>
            ) : (
              <>Todo al <span className="text-success">día</span> ✓</>
            )}
          </h1>

          {/* Stat pills */}
          {counts.total > 0 && (
            <div className="flex flex-wrap gap-2 mt-4">
              {counts.cliente > 0 && (
                <StatPill icon={Users} label={`${counts.cliente} cliente${counts.cliente > 1 ? "s" : ""}`} color="primary" />
              )}
              {counts.membresia > 0 && (
                <StatPill icon={CreditCard} label={`${counts.membresia} membresía${counts.membresia > 1 ? "s" : ""}`} color="gold" />
              )}
              {counts.reserva > 0 && (
                <StatPill icon={CalendarDays} label={`${counts.reserva} reserva${counts.reserva > 1 ? "s" : ""}`} color="success" />
              )}
            </div>
          )}
        </section>

        <NotificationBanner />

        {/* ── TABS ───────────────────────────────────────────────── */}
        <div className="sticky top-14 sm:top-16 z-10 -mx-4 sm:-mx-6 px-4 sm:px-6 pt-1 pb-3 bg-background/85 backdrop-blur-xl">
          <nav className="flex gap-1 bg-card border border-border rounded-2xl p-1 shadow-sm">
            {TABS.map((tab) => {
              const count = counts[tab.countKey];
              const isActive = filter === tab.key;
              const TabIcon = tab.icon;
              return (
                <button
                  key={tab.key}
                  onClick={() => setFilter(tab.key)}
                  className={cn(
                    "flex-1 flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 px-1.5 sm:px-3 py-2.5 sm:py-2 rounded-xl text-[11px] sm:text-[12px] font-semibold transition-all duration-200 min-w-0",
                    isActive
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                  )}
                >
                  <TabIcon className={cn("w-[15px] h-[15px] shrink-0", isActive ? "opacity-100" : "opacity-70")} />
                  <span className="truncate leading-none">{tab.shortLabel}</span>
                  {count > 0 && (
                    <span className={cn(
                      "hidden sm:grid min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold tabular-nums place-items-center shrink-0",
                      isActive ? "bg-white/25 text-white" : "bg-muted text-muted-foreground"
                    )}>
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* ── FEED ───────────────────────────────────────────────── */}
        <div className="mt-3">
          {filtered.length === 0 ? (
            <EmptyState hasActions={actions.length > 0} filter={filter} />
          ) : (
            <>
              <SwipeHint />
              <div className="flex flex-col gap-3">
                {filtered.map((action, i) => (
                  <div
                    key={action.id}
                    className="animate-fade-slide-in"
                    style={{ animationDelay: `${i * 45}ms` }}
                  >
                    <ActionCard action={action} highlighted={action.id === highlightId} />
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Sub-components
// ──────────────────────────────────────────────────────────────────────────

function StatPill({
  icon: Icon,
  label,
  color,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  color: "primary" | "gold" | "success";
}) {
  const styles = {
    primary: "bg-primary-soft text-primary border-primary/20",
    gold:    "bg-gold-soft text-gold border-gold/20",
    success: "bg-success/10 text-success border-success/20",
  };
  return (
    <div className={cn("inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[12px] font-semibold", styles[color])}>
      <Icon className="w-3.5 h-3.5" />
      {label}
    </div>
  );
}

function EmptyState({ hasActions, filter }: { hasActions: boolean; filter: Filter }) {
  const icons: Record<Filter, React.ComponentType<{ className?: string }>> = {
    all: Zap,
    cliente: Users,
    membresia: CreditCard,
    reserva: CalendarDays,
  };
  const Icon = icons[filter];
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center animate-fade-slide-in">
      <div className="w-14 h-14 rounded-2xl bg-muted grid place-items-center mb-4">
        <Icon className="w-6 h-6 text-muted-foreground/50" />
      </div>
      <p className="text-[13px] font-medium text-muted-foreground">
        {hasActions ? "No hay acciones de este tipo" : "Sin acciones pendientes"}
      </p>
      {!hasActions && (
        <p className="text-[12px] text-muted-foreground/60 mt-1">
          Reenvía mensajes al bot para que aparezcan aquí
        </p>
      )}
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
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("theme", next ? "dark" : "light");
  }

  if (!mounted) return <div className="w-9 h-9" />;

  return (
    <button
      onClick={toggle}
      className="w-9 h-9 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted/60 grid place-items-center transition-all duration-150"
      title={isDark ? "Modo claro" : "Modo oscuro"}
    >
      {isDark
        ? <Sun className="w-[17px] h-[17px]" />
        : <Moon className="w-[17px] h-[17px]" />
      }
    </button>
  );
}
