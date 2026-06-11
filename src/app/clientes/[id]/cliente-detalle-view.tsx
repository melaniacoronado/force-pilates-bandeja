"use client";

import { useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowLeft,
  Mail,
  IdCard,
  CalendarDays,
  Infinity as InfinityIcon,
  ChevronDown,
  Clock,
  CheckCircle2,
  AlertCircle,
  History,
  CreditCard,
  DollarSign,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { OrigenBadge } from "@/components/origen-badge";
import type { MembershipRow } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ClienteBase {
  id: string;
  nombre: string;
  apellido: string;
  email: string;
  fitune_id: string | null;
  created_at: string;
  origen: string | null;
}

interface ReservaRow {
  id: string;
  parsed_data: Record<string, unknown>;
  confirm_payload: Record<string, unknown> | null;
  confirmed_at: string | null;
  status: string;
}

interface Props {
  cliente: ClienteBase;
  memberships: MembershipRow[];
  proximasReservas: ReservaRow[];
}

const PAQUETE_TOTALES: Record<string, number | "ilimitado"> = {
  "Sesión Prueba": 1,
  "1 Sesión": 1,
  "4 Sesiones": 4,
  "8 Sesiones": 8,
  "12 Sesiones": 12,
  "16 Sesiones": 16,
  "Ilimitado": "ilimitado",
};

function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return null;
  const target = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("es-MX", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatPrecio(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 0,
  }).format(n);
}

/**
 * Una membresía está "activa" mientras NO haya vencido (fecha_fin >= hoy),
 * AUNQUE ya se hayan consumido todos sus créditos. Pedido de Mel (2026-06-11):
 * un paquete consumido pero vigente debe seguir mostrándose como activo con 0
 * créditos, no caer a "Sin paquete activo". (Coincide con la vista
 * clients_with_active_package del 20260611_active_includes_consumed.sql.)
 */
function membresiaEstaActiva(m: MembershipRow): boolean {
  const dias = daysUntil(m.fecha_fin);
  return dias !== null && dias >= 0;
}

/** ¿Le quedan créditos (o es Ilimitado)? Para preferir un paquete fresco. */
function tieneCreditos(m: MembershipRow): boolean {
  if (m.paquete === "Ilimitado" || m.sesiones_totales === null) return true;
  return m.sesiones_usadas < m.sesiones_totales;
}

const MONTH_LABELS_ES = [
  "Ene", "Feb", "Mar", "Abr", "May", "Jun",
  "Jul", "Ago", "Sep", "Oct", "Nov", "Dic",
];

interface MonthBucket {
  key: string;       // "YYYY-MM"
  label: string;     // "May 26"
  total: number;
  count: number;
}

/**
 * Agrupa pagos del cliente por mes basándose en `fecha_inicio` de cada
 * membresía. Llena los meses sin pagos con total=0 para que las barras
 * mantengan continuidad temporal. Retorna en orden cronológico ascendente.
 *
 * Por qué `fecha_inicio` y no `created_at`: para Fátima lo relevante es
 * cuándo arrancó el paquete (cuándo cobró), no cuándo se metió a la BD.
 */
function aggregateRevenueByMonth(
  memberships: MembershipRow[],
  monthsToShow = 6
): { buckets: MonthBucket[]; total: number; bestMonth: MonthBucket | null } {
  if (memberships.length === 0) {
    return { buckets: [], total: 0, bestMonth: null };
  }

  const grouped = new Map<string, MonthBucket>();
  let total = 0;

  for (const m of memberships) {
    const [y, mo] = m.fecha_inicio.split("-").map(Number);
    if (!y || !mo) continue;
    const key = `${y}-${String(mo).padStart(2, "0")}`;
    const label = `${MONTH_LABELS_ES[mo - 1]} ${String(y).slice(2)}`;
    const precio = Number(m.precio) || 0;
    total += precio;

    const existing = grouped.get(key);
    if (existing) {
      existing.total += precio;
      existing.count += 1;
    } else {
      grouped.set(key, { key, label, total: precio, count: 1 });
    }
  }

  // Llenar últimos N meses (desde hoy hacia atrás) con 0 cuando no hay pagos.
  const now = new Date();
  const filled: MonthBucket[] = [];
  for (let i = monthsToShow - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const mo = d.getMonth() + 1;
    const key = `${y}-${String(mo).padStart(2, "0")}`;
    const label = `${MONTH_LABELS_ES[mo - 1]} ${String(y).slice(2)}`;
    const existing = grouped.get(key);
    filled.push(existing ?? { key, label, total: 0, count: 0 });
  }

  // El mejor mes lo calculamos sobre TODOS los buckets (no solo los visibles),
  // así si Fátima tiene un cliente con un pago grande hace 1 año, no lo pierde.
  const bestMonth = Array.from(grouped.values()).reduce<MonthBucket | null>(
    (best, b) => (best === null || b.total > best.total ? b : best),
    null
  );

  return { buckets: filled, total, bestMonth };
}

export function ClienteDetalleView({ cliente, memberships, proximasReservas }: Props) {
  const [showHistorial, setShowHistorial] = useState(false);

  const nombreCompleto = `${cliente.nombre} ${cliente.apellido}`.trim();
  const iniciales = (
    (cliente.nombre[0] ?? "") + (cliente.apellido[0] ?? "")
  ).toUpperCase();

  // La membresía activa: primer match de la lista (ya viene ordenada desc).
  const activa = useMemo(() => {
    const vigentes = memberships.filter(membresiaEstaActiva);
    if (vigentes.length === 0) return null;
    // Preferir las que aún tienen créditos; entre empates, fecha_fin más lejana.
    const ordenadas = [...vigentes].sort((a, b) => {
      const aHas = tieneCreditos(a);
      const bHas = tieneCreditos(b);
      if (aHas !== bHas) return aHas ? -1 : 1;
      return a.fecha_fin < b.fecha_fin ? 1 : a.fecha_fin > b.fecha_fin ? -1 : 0;
    });
    return ordenadas[0];
  }, [memberships]);

  const historial = useMemo(
    () => memberships.filter((m) => m.id !== activa?.id),
    [memberships, activa]
  );

  // Revenue del cliente — agrupado por mes para la sección de ingresos.
  // Incluye TODAS las membresías (activa + historial), no solo el historial,
  // porque Fátima quiere ver cuánto ha pagado en total.
  const revenue = useMemo(
    () => aggregateRevenueByMonth(memberships, 6),
    [memberships]
  );

  return (
    <div className="min-h-screen bg-background">
      {/* ── HEADER ─────────────────────────────────────────────── */}
      <header className="sticky top-0 z-20 border-b border-border/60 bg-background/85 backdrop-blur-xl">
        <div className="mx-auto max-w-2xl px-4 sm:px-6">
          <div className="flex items-center justify-between h-14 sm:h-16 gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Link
                href="/clientes"
                className="w-9 h-9 -ml-1.5 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted/60 grid place-items-center transition-all duration-150 shrink-0"
                aria-label="Volver a clientes"
              >
                <ArrowLeft className="w-[18px] h-[18px]" />
              </Link>
              <div className="w-8 h-8 rounded-full overflow-hidden bg-black ring-2 ring-primary/20 shrink-0">
                <Image src="/logo_force.png" alt="Force" width={32} height={32} priority className="w-full h-full object-cover" />
              </div>
              <span className="text-[15px] font-extrabold tracking-[-0.01em] text-foreground truncate">
                Cliente
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <ThemeToggle />
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 sm:px-6 pb-24">
        {/* ── HERO (avatar + nombre + contacto) ─────────────────── */}
        <section className="pt-6 pb-5 animate-fade-slide-in">
          <div className="flex items-center gap-4">
            <div className={cn(
              "shrink-0 w-16 h-16 rounded-2xl grid place-items-center font-extrabold text-[20px] tracking-tight",
              activa ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
            )}>
              {iniciales || "—"}
            </div>
            <div className="min-w-0">
              <h1 className="text-[22px] sm:text-[26px] font-extrabold tracking-[-0.02em] text-foreground leading-tight truncate">
                {nombreCompleto || cliente.email}
              </h1>
              <p className="text-[13px] text-muted-foreground mt-0.5">
                Cliente desde {formatDate(cliente.created_at.slice(0, 10))}
              </p>
              {cliente.origen && (
                <div className="mt-1.5">
                  <OrigenBadge origen={cliente.origen} />
                </div>
              )}
            </div>
          </div>

          {/* Datos de contacto */}
          <div className="mt-4 flex flex-col gap-1.5">
            <ContactLine icon={Mail} label="Email" value={cliente.email} />
            {cliente.fitune_id && (
              <ContactLine icon={IdCard} label="ID FitTune" value={cliente.fitune_id} mono />
            )}
          </div>
        </section>

        {/* ── MEMBRESÍA ACTIVA ──────────────────────────────────── */}
        <section className="animate-fade-slide-in" style={{ animationDelay: "60ms" }}>
          <SectionLabel>Membresía actual</SectionLabel>
          {activa ? (
            <MembresiaActivaCard m={activa} />
          ) : (
            <div className="rounded-2xl border border-dashed border-border bg-card/50 p-5 text-center">
              <div className="w-11 h-11 mx-auto rounded-xl bg-muted grid place-items-center mb-2">
                <AlertCircle className="w-5 h-5 text-muted-foreground" />
              </div>
              <p className="text-foreground font-semibold text-[14px]">Sin paquete activo</p>
              <p className="text-muted-foreground text-[12.5px] mt-1">
                {memberships.length === 0
                  ? "Este cliente nunca ha tenido membresía registrada en el sistema."
                  : "Su último paquete venció o se consumió."}
              </p>
            </div>
          )}
        </section>

        {/* ── PRÓXIMAS RESERVAS ─────────────────────────────────── */}
        <section className="mt-7 animate-fade-slide-in" style={{ animationDelay: "120ms" }}>
          <SectionLabel>
            Próximas reservas{" "}
            <span className="text-muted-foreground/70 font-bold tabular-nums">
              {proximasReservas.length}
            </span>
          </SectionLabel>
          {proximasReservas.length === 0 ? (
            <p className="text-muted-foreground text-[13px] px-1">
              No tiene reservas próximas registradas en la bandeja.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {proximasReservas.map((r) => (
                <ReservaCard key={r.id} reserva={r} />
              ))}
            </div>
          )}
        </section>

        {/* ── INGRESOS MENSUALES ────────────────────────────────── */}
        {memberships.length > 0 && (
          <section className="mt-7 animate-fade-slide-in" style={{ animationDelay: "150ms" }}>
            <SectionLabel>
              <span className="inline-flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5" />
                Ingresos del cliente
              </span>
            </SectionLabel>
            <IngresosCard revenue={revenue} />
          </section>
        )}

        {/* ── HISTORIAL ─────────────────────────────────────────── */}
        {historial.length > 0 && (
          <section className="mt-7 animate-fade-slide-in" style={{ animationDelay: "180ms" }}>
            <button
              onClick={() => setShowHistorial((v) => !v)}
              className="flex items-center justify-between w-full px-1 py-1 group"
              aria-expanded={showHistorial}
            >
              <SectionLabel>
                <span className="inline-flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5" />
                  Historial de membresías{" "}
                  <span className="text-muted-foreground/70 font-bold tabular-nums">
                    {historial.length}
                  </span>
                </span>
              </SectionLabel>
              <ChevronDown
                className={cn(
                  "w-4 h-4 text-muted-foreground transition-transform duration-200",
                  showHistorial ? "rotate-180" : ""
                )}
              />
            </button>
            {showHistorial && (
              <div className="flex flex-col gap-2 mt-1 animate-fade-slide-in">
                {historial.map((m) => (
                  <HistorialCard key={m.id} m={m} />
                ))}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

// ─── Sub-componentes ─────────────────────────────────────────────

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-[11px] font-bold uppercase tracking-[0.08em] text-muted-foreground mb-2 px-1 flex items-center gap-1.5">
      {children}
    </h2>
  );
}

function ContactLine({
  icon: Icon,
  label,
  value,
  mono,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-card border border-border">
      <Icon className="w-4 h-4 text-muted-foreground shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground/80">
          {label}
        </p>
        <p
          className={cn(
            "text-[13.5px] text-foreground truncate font-medium",
            mono && "font-mono tabular-nums"
          )}
        >
          {value}
        </p>
      </div>
    </div>
  );
}

function MembresiaActivaCard({ m }: { m: MembershipRow }) {
  const isIlimitado = m.paquete === "Ilimitado";
  const totales = PAQUETE_TOTALES[m.paquete];
  const usados = m.sesiones_usadas;
  const restantes =
    !isIlimitado && typeof totales === "number" ? totales - usados : null;

  const progressPct =
    !isIlimitado && typeof totales === "number" && totales > 0
      ? Math.min(100, Math.max(0, (usados / totales) * 100))
      : 0;

  const dias = daysUntil(m.fecha_fin);
  const venceSoon = dias !== null && dias <= 7 && dias >= 0;

  return (
    <div className="relative overflow-hidden rounded-2xl bg-card border border-border shadow-sm">
      {/* Acento dorado en la esquina */}
      <div className="absolute -top-12 -right-12 w-32 h-32 rounded-full bg-gold/10 blur-2xl pointer-events-none" />

      <div className="relative p-4 sm:p-5">
        {/* Paquete + estado */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-primary mb-1">
              Paquete activo
            </p>
            <h3 className="text-[20px] sm:text-[22px] font-extrabold tracking-tight text-foreground leading-tight">
              {m.paquete}
            </h3>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-success/10 text-success text-[11px] font-bold border border-success/20 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
            Vigente
          </span>
        </div>

        {/* Big number sesiones / ilimitado */}
        <div className="mt-4 mb-3">
          {isIlimitado ? (
            <div className="flex items-center gap-2 text-success">
              <InfinityIcon className="w-7 h-7" />
              <span className="text-[22px] font-extrabold tracking-tight">Sin tope de sesiones</span>
            </div>
          ) : typeof restantes === "number" && typeof totales === "number" ? (
            <>
              <div className="flex items-baseline gap-1.5">
                <span className={cn(
                  "text-[42px] sm:text-[48px] font-extrabold tabular-nums leading-none tracking-tight",
                  restantes === 0 ? "text-destructive" :
                  restantes <= 2 ? "text-warning" : "text-primary"
                )}>
                  {restantes}
                </span>
                <span className="text-[16px] font-semibold text-muted-foreground tabular-nums">
                  / {totales} sesiones
                </span>
              </div>
              <p className="text-[12px] text-muted-foreground mt-1 font-medium">
                {usados} {usados === 1 ? "usada" : "usadas"}
              </p>

              {/* Progress bar */}
              <div className="mt-3 h-2 w-full rounded-full bg-muted overflow-hidden">
                <div
                  className={cn(
                    "h-full rounded-full transition-all duration-500",
                    progressPct >= 100 ? "bg-destructive" :
                    progressPct >= 75  ? "bg-warning"     :
                                         "bg-primary"
                  )}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </>
          ) : null}
        </div>

        {/* Detalles abajo */}
        <div className="grid grid-cols-2 gap-2 mt-4 pt-4 border-t border-border/70">
          <DetailItem label="Vence" value={formatDate(m.fecha_fin)} accent={venceSoon ? "warning" : "default"} />
          <DetailItem label="Inicio" value={formatDate(m.fecha_inicio)} />
          <DetailItem label="Precio" value={formatPrecio(Number(m.precio))} />
          <DetailItem label="Método" value={m.metodo_pago} />
        </div>
      </div>
    </div>
  );
}

function DetailItem({
  label,
  value,
  accent = "default",
}: {
  label: string;
  value: string;
  accent?: "default" | "warning";
}) {
  return (
    <div>
      <p className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground/80">
        {label}
      </p>
      <p className={cn(
        "text-[13.5px] font-semibold mt-0.5",
        accent === "warning" ? "text-warning" : "text-foreground"
      )}>
        {value}
      </p>
    </div>
  );
}

function ReservaCard({ reserva }: { reserva: ReservaRow }) {
  const cp = (reserva.confirm_payload ?? {}) as {
    clase?: string;
    fecha?: string;
    hora?: string;
  };

  const dias = daysUntil(cp.fecha ?? null);
  const isPending = reserva.status === "fitune_pending";

  return (
    <div className={cn(
      "flex items-center gap-3 p-3 rounded-2xl bg-card border shadow-sm",
      isPending ? "border-warning/40" : "border-border"
    )}>
      <div className={cn(
        "shrink-0 w-11 h-11 rounded-xl grid place-items-center",
        isPending ? "bg-warning/10 text-warning" : "bg-success/10 text-success"
      )}>
        {isPending ? <Clock className="w-5 h-5" /> : <CheckCircle2 className="w-5 h-5" />}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[14px] font-semibold text-foreground truncate">
          {cp.clase ?? "Clase"}
        </p>
        <div className="flex items-center gap-2 flex-wrap mt-0.5 text-[12px] text-muted-foreground">
          <span className="inline-flex items-center gap-1 font-medium">
            <CalendarDays className="w-3 h-3" />
            {formatDate(cp.fecha ?? null)}
          </span>
          {cp.hora && (
            <span className="inline-flex items-center gap-1 font-medium">
              <Clock className="w-3 h-3" />
              {cp.hora}
            </span>
          )}
        </div>
      </div>
      <span className={cn(
        "shrink-0 text-[11px] font-bold tabular-nums",
        dias !== null && dias <= 1 ? "text-primary" : "text-muted-foreground"
      )}>
        {dias === 0 ? "Hoy"
          : dias === 1 ? "Mañana"
          : dias !== null && dias > 0 ? `En ${dias}d`
          : ""}
      </span>
    </div>
  );
}

function HistorialCard({ m }: { m: MembershipRow }) {
  const isIlimitado = m.paquete === "Ilimitado";
  const totales = PAQUETE_TOTALES[m.paquete];
  const usados = m.sesiones_usadas;
  const dias = daysUntil(m.fecha_fin);
  const vencido = dias !== null && dias < 0;
  const consumido =
    !isIlimitado &&
    typeof totales === "number" &&
    usados >= totales;

  return (
    <div className="flex flex-col p-3 rounded-2xl bg-card border border-border gap-2.5">
      {/* Fila 1: icono + paquete + estado */}
      <div className="flex items-center gap-3">
        <div className="shrink-0 w-10 h-10 rounded-xl bg-muted text-muted-foreground grid place-items-center">
          <History className="w-4 h-4" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-[13.5px] font-semibold text-foreground truncate">{m.paquete}</p>
          <p className="text-[11.5px] text-muted-foreground mt-0.5">
            {formatDate(m.fecha_inicio)} → {formatDate(m.fecha_fin)}
            {!isIlimitado && typeof totales === "number" && (
              <>
                {" · "}
                <span className="tabular-nums">{usados}/{totales} usadas</span>
              </>
            )}
          </p>
        </div>
        <span className="shrink-0 text-[10.5px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-muted text-muted-foreground">
          {consumido ? "Consumido" : vencido ? "Vencido" : "Cerrado"}
        </span>
      </div>

      {/* Fila 2: monto + método (separado por divisor sutil) */}
      <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground tabular-nums">
          <DollarSign className="w-3.5 h-3.5 text-success" />
          {formatPrecio(Number(m.precio))}
        </div>
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-muted/60 text-muted-foreground text-[11px] font-semibold">
          <CreditCard className="w-3 h-3" />
          {m.metodo_pago}
        </span>
      </div>
    </div>
  );
}

function IngresosCard({
  revenue,
}: {
  revenue: { buckets: MonthBucket[]; total: number; bestMonth: MonthBucket | null };
}) {
  const { buckets, total, bestMonth } = revenue;

  // Promedio: solo sobre meses con pago > 0 (sino se "diluye" con ceros vacíos)
  const monthsWithPayment = buckets.filter((b) => b.total > 0);
  const promedio =
    monthsWithPayment.length > 0
      ? Math.round(monthsWithPayment.reduce((s, b) => s + b.total, 0) / monthsWithPayment.length)
      : 0;

  // Para escalar las barras, normalizamos contra el bucket visible más alto.
  // Si todos son cero (cliente sin pagos en los últimos 6 meses pero con
  // historial antiguo), las barras se ven planas y eso comunica correctamente.
  const maxBucket = Math.max(...buckets.map((b) => b.total), 1);

  return (
    <div className="rounded-2xl bg-card border border-border shadow-sm overflow-hidden">
      {/* ── Resumen arriba ──────────────────────── */}
      <div className="p-4 sm:p-5">
        <div className="flex items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground/80 mb-0.5">
              Total acumulado
            </p>
            <p className="text-[28px] sm:text-[32px] font-extrabold tracking-tight text-foreground tabular-nums leading-none">
              {formatPrecio(total)}
            </p>
          </div>
          {promedio > 0 && (
            <div className="text-right">
              <p className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground/80 mb-0.5">
                Prom. mensual
              </p>
              <p className="text-[15px] font-bold text-foreground tabular-nums leading-none">
                {formatPrecio(promedio)}
              </p>
            </div>
          )}
        </div>

        {bestMonth && bestMonth.total > 0 && (
          <div className="mt-3 inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-success">
            <TrendingUp className="w-3.5 h-3.5" />
            Mejor mes:{" "}
            <span className="text-foreground tabular-nums">
              {bestMonth.label} · {formatPrecio(bestMonth.total)}
            </span>
          </div>
        )}
      </div>

      {/* ── Barras por mes ─────────────────────── */}
      <div className="px-3 sm:px-4 pb-4 pt-1">
        <p className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground/80 mb-2 px-1">
          Últimos 6 meses
        </p>
        {/* h-32 = 128px total. Reservamos ~14px label arriba + ~14px label
            abajo + 8px gaps → ~92px usables para las barras. */}
        <div className="flex items-end justify-between gap-1.5 h-32">
          {buckets.map((b) => {
            const pct = (b.total / maxBucket) * 100;
            const hasPayment = b.total > 0;
            // Altura calculada en píxeles para que SÍ se renderice — el %
            // dependía de un padre con h-full sin altura intrínseca y
            // colapsaba a 0. Min 10px para que la barra se sienta.
            const barHeightPx = hasPayment ? Math.max(10, (pct / 100) * 92) : 6;
            return (
              <div
                key={b.key}
                className="flex-1 flex flex-col items-center justify-end gap-1 min-w-0 group"
                title={hasPayment ? `${b.label}: ${formatPrecio(b.total)} (${b.count} ${b.count === 1 ? "pago" : "pagos"})` : `${b.label}: sin pagos`}
              >
                {/* Monto encima de la barra (solo si hay pago) */}
                <span
                  className={cn(
                    "text-[9.5px] font-bold tabular-nums leading-none h-3",
                    hasPayment ? "text-foreground" : "text-transparent"
                  )}
                >
                  {hasPayment ? formatCurrencyShort(b.total) : "·"}
                </span>

                {/* Barra (altura en px, no %) */}
                <div
                  className={cn(
                    "w-full max-w-[34px] rounded-md transition-all duration-500",
                    hasPayment
                      ? "bg-primary group-hover:bg-primary/90"
                      : "bg-muted"
                  )}
                  style={{ height: `${barHeightPx}px` }}
                />

                {/* Label mes */}
                <span className="text-[10px] font-semibold text-muted-foreground tracking-tight leading-none">
                  {b.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Formato corto tipo "$2.7k" para no romper las columnas estrechas en móvil. */
function formatCurrencyShort(n: number): string {
  if (n >= 1000) {
    const k = n / 1000;
    return `$${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return `$${n}`;
}
