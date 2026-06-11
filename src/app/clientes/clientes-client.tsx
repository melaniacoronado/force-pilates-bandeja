"use client";

import { useMemo, useState } from "react";
import Image from "next/image";
import { Search, X, Users as UsersIcon, Sparkles, AlertTriangle, ArrowUpDown } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { ClienteCard } from "@/components/clientes/cliente-card";
import { SyncButton, type LastSyncInfo } from "@/components/clientes/sync-button";
import type { ClienteListItem } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Props {
  initialClientes: ClienteListItem[];
  lastSync: LastSyncInfo | null;
}

type Filter = "all" | "activo" | "con_creditos" | "vence_pronto" | "sin_paquete";

const FILTERS: { key: Filter; label: string; shortLabel: string }[] = [
  { key: "all",          label: "Todos",        shortLabel: "Todos" },
  { key: "activo",       label: "Con paquete",  shortLabel: "Activos" },
  { key: "con_creditos", label: "Con créditos", shortLabel: "Créditos" },
  { key: "vence_pronto", label: "Vence pronto", shortLabel: "Vencen" },
  { key: "sin_paquete",  label: "Sin paquete",  shortLabel: "Sin paq." },
];

type Sort = "nombre" | "reciente";

const SORTS: { key: Sort; label: string }[] = [
  { key: "nombre",   label: "Nombre" },
  { key: "reciente", label: "Recién agregados" },
];

const SOON_DAYS = 7;

function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  // Construir como local-time, no UTC. Mismo patrón que el parser.
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return null;
  const target = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = target.getTime() - today.getTime();
  return Math.round(diff / 86_400_000);
}

/** ¿El cliente tiene créditos disponibles (o paquete Ilimitado vigente)? */
function tieneCreditosDisponibles(c: ClienteListItem): boolean {
  if (!c.paquete_activo) return false;
  if (c.paquete_activo === "Ilimitado") return true;
  return typeof c.sesiones_restantes === "number" && c.sesiones_restantes > 0;
}

export function ClientesClient({ initialClientes, lastSync }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("activo");
  const [sort, setSort] = useState<Sort>("reciente");

  // Counts por categoría — siempre sobre la lista completa (no afectados por search).
  const counts = useMemo(() => {
    const c = {
      all: initialClientes.length,
      activo: 0,
      con_creditos: 0,
      vence_pronto: 0,
      sin_paquete: 0,
    };
    for (const cl of initialClientes) {
      if (!cl.paquete_activo) {
        c.sin_paquete++;
      } else {
        c.activo++;
        if (tieneCreditosDisponibles(cl)) c.con_creditos++;
        const d = daysUntil(cl.paquete_vence);
        if (d !== null && d <= SOON_DAYS && d >= 0) c.vence_pronto++;
      }
    }
    return c;
  }, [initialClientes]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = initialClientes.filter((c) => {
      // Filtro de búsqueda primero
      if (q) {
        const full = `${c.nombre} ${c.apellido}`.toLowerCase();
        const email = c.email.toLowerCase();
        if (!full.includes(q) && !email.includes(q)) return false;
      }
      // Filtro de categoría
      if (filter === "activo") return Boolean(c.paquete_activo);
      if (filter === "con_creditos") return tieneCreditosDisponibles(c);
      if (filter === "sin_paquete") return !c.paquete_activo;
      if (filter === "vence_pronto") {
        if (!c.paquete_activo) return false;
        const d = daysUntil(c.paquete_vence);
        return d !== null && d <= SOON_DAYS && d >= 0;
      }
      return true;
    });

    // Orden
    if (sort === "nombre") {
      return [...list].sort((a, b) =>
        `${a.nombre} ${a.apellido}`.localeCompare(`${b.nombre} ${b.apellido}`, "es")
      );
    }
    // Recién agregados (created_at desc). Sin fecha → al final.
    const ts = (c: ClienteListItem) =>
      c.created_at ? new Date(c.created_at).getTime() : 0;
    return [...list].sort((a, b) => ts(b) - ts(a));
  }, [initialClientes, query, filter, sort]);

  return (
    <div className="min-h-screen bg-background">
      {/* ── HEADER ─────────────────────────────────────────────── */}
      <header className="sticky top-0 z-20 border-b border-border/60 bg-background/85 backdrop-blur-xl">
        <div className="mx-auto max-w-2xl px-4 sm:px-6">
          <div className="flex items-center justify-between h-14 sm:h-16">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full overflow-hidden bg-black ring-2 ring-primary/20 shrink-0">
                <Image src="/logo_force.png" alt="Force" width={32} height={32} priority className="w-full h-full object-cover" />
              </div>
              <span className="text-[17px] font-extrabold tracking-[-0.01em] text-foreground">
                Force <span className="text-primary font-semibold">Studio</span>
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <ThemeToggle />
              <div className="w-8 h-8 rounded-full bg-primary text-primary-foreground grid place-items-center font-bold text-[13px] shrink-0 ml-0.5">
                F
              </div>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 sm:px-6 pb-24">
        {/* ── HERO ───────────────────────────────────────────────── */}
        <section className="pt-7 pb-4 animate-fade-slide-in">
          <p className="text-[13px] font-semibold text-muted-foreground tracking-wide uppercase mb-1">
            Clientes
          </p>
          <h1 className="text-[28px] sm:text-[34px] font-extrabold tracking-[-0.02em] text-foreground leading-tight">
            <span className="text-primary">{counts.all}</span> clientes en tu base
          </h1>

          {/* Mini-stats */}
          <div className="flex flex-wrap gap-2 mt-4">
            <MiniStat icon={Sparkles}      label={`${counts.activo} con paquete`}     tone="primary" />
            <MiniStat icon={AlertTriangle} label={`${counts.vence_pronto} vencen pronto`} tone="warning" />
            <MiniStat icon={UsersIcon}     label={`${counts.sin_paquete} sin paquete`}    tone="muted" />
          </div>

          {/* Sincronización FitTune → app */}
          <div className="mt-4 flex justify-end">
            <SyncButton lastSync={lastSync} />
          </div>
        </section>

        {/* ── SEARCH ─────────────────────────────────────────────── */}
        <div className="sticky top-14 sm:top-16 z-10 -mx-4 sm:-mx-6 px-4 sm:px-6 pt-1 pb-3 bg-background/85 backdrop-blur-xl">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[16px] h-[16px] text-muted-foreground pointer-events-none" />
            <input
              type="text"
              inputMode="search"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="Buscar por nombre o email…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="w-full pl-10 pr-10 py-3 rounded-2xl bg-card border border-border text-[15px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary/40 shadow-sm transition-all"
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full grid place-items-center text-muted-foreground hover:text-foreground hover:bg-muted/60"
                aria-label="Limpiar"
              >
                <X className="w-[15px] h-[15px]" />
              </button>
            )}
          </div>

          {/* Filtros chips */}
          <nav className="flex gap-1.5 mt-2.5 overflow-x-auto no-scrollbar -mx-1 px-1">
            {FILTERS.map((f) => {
              const count = counts[f.key];
              const isActive = filter === f.key;
              return (
                <button
                  key={f.key}
                  onClick={() => setFilter(f.key)}
                  className={cn(
                    "shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12.5px] font-semibold transition-all duration-150",
                    isActive
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "bg-card border border-border text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>{f.shortLabel}</span>
                  <span className={cn(
                    "tabular-nums text-[11px] font-bold",
                    isActive ? "text-white/85" : "text-muted-foreground/70"
                  )}>
                    {count}
                  </span>
                </button>
              );
            })}
          </nav>

          {/* Orden */}
          <div className="flex items-center gap-1.5 mt-2 overflow-x-auto no-scrollbar -mx-1 px-1">
            <span className="shrink-0 inline-flex items-center gap-1 text-[11.5px] font-semibold text-muted-foreground/80 pr-0.5">
              <ArrowUpDown className="w-[13px] h-[13px]" />
              Ordenar
            </span>
            {SORTS.map((s) => {
              const isActive = sort === s.key;
              return (
                <button
                  key={s.key}
                  onClick={() => setSort(s.key)}
                  className={cn(
                    "shrink-0 px-2.5 py-1 rounded-full text-[12px] font-semibold transition-all duration-150",
                    isActive
                      ? "bg-foreground text-background shadow-sm"
                      : "bg-card border border-border text-muted-foreground hover:text-foreground"
                  )}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* ── LISTA ──────────────────────────────────────────────── */}
        <div className="mt-3">
          {filtered.length === 0 ? (
            <EmptyState hasResults={initialClientes.length > 0} query={query} />
          ) : (
            <div className="flex flex-col gap-2.5">
              {filtered.map((c, i) => (
                <div
                  key={c.id}
                  className="animate-fade-slide-in"
                  style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }}
                >
                  <ClienteCard cliente={c} />
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

// ─── Sub-componentes ─────────────────────────────────────────────

function MiniStat({
  icon: Icon,
  label,
  tone,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  tone: "primary" | "warning" | "muted";
}) {
  const styles = {
    primary: "bg-primary/10 text-primary border-primary/20",
    warning: "bg-warning/10 text-warning border-warning/20",
    muted:   "bg-muted text-muted-foreground border-border",
  }[tone];

  return (
    <div className={cn(
      "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[12px] font-semibold",
      styles
    )}>
      <Icon className="w-[13px] h-[13px]" />
      <span>{label}</span>
    </div>
  );
}

function EmptyState({ hasResults, query }: { hasResults: boolean; query: string }) {
  if (query.trim()) {
    return (
      <div className="text-center py-12 px-6 animate-fade-slide-in">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-muted grid place-items-center mb-3">
          <Search className="w-6 h-6 text-muted-foreground" />
        </div>
        <p className="text-foreground font-semibold mb-1">Sin resultados</p>
        <p className="text-muted-foreground text-[13.5px]">
          No encontré clientes con &ldquo;{query}&rdquo;.
        </p>
      </div>
    );
  }
  return (
    <div className="text-center py-12 px-6 animate-fade-slide-in">
      <div className="w-14 h-14 mx-auto rounded-2xl bg-muted grid place-items-center mb-3">
        <UsersIcon className="w-6 h-6 text-muted-foreground" />
      </div>
      <p className="text-foreground font-semibold mb-1">
        {hasResults ? "No hay clientes en esta categoría" : "Aún no hay clientes"}
      </p>
      <p className="text-muted-foreground text-[13.5px]">
        {hasResults ? "Prueba con otro filtro." : "Cuando entren altas a la bandeja, aparecerán aquí."}
      </p>
    </div>
  );
}
