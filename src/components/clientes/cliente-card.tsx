"use client";

import Link from "next/link";
import { ChevronRight, Infinity as InfinityIcon, AlertTriangle } from "lucide-react";
import type { ClienteListItem } from "@/lib/types";
import { OrigenBadge } from "@/components/origen-badge";
import { cn } from "@/lib/utils";

interface Props {
  cliente: ClienteListItem;
}

// Cuántas sesiones del paquete son fijas — usado para pintar la barra. Mantengo
// un mapa explícito en vez de un default global porque "1 Sesión" y "Sesión Prueba"
// pintan barras MUY cortas y conviene que la UX lo deje claro.
const PAQUETE_TOTALES: Record<string, number | "ilimitado"> = {
  "Sesión Prueba": 1,
  "1 Sesión": 1,
  "4 Sesiones": 4,
  "8 Sesiones": 8,
  "12 Sesiones": 12,
  "16 Sesiones": 16,
  "Ilimitado": "ilimitado",
};

const SOON_DAYS = 7;

function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return null;
  const target = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

function formatVence(iso: string | null, days: number | null): string {
  if (!iso || days === null) return "—";
  if (days < 0) return `Venció hace ${-days} ${-days === 1 ? "día" : "días"}`;
  if (days === 0) return "Vence hoy";
  if (days === 1) return "Vence mañana";
  if (days <= 14) return `Vence en ${days} días`;
  // dd MMM en español sin pull de date-fns
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString("es-MX", { day: "2-digit", month: "short" });
}

export function ClienteCard({ cliente }: Props) {
  const nombreCompleto = `${cliente.nombre} ${cliente.apellido}`.trim();
  const iniciales = (
    (cliente.nombre[0] ?? "") + (cliente.apellido[0] ?? "")
  ).toUpperCase();

  const hasPaquete = Boolean(cliente.paquete_activo);
  const isIlimitado = cliente.paquete_activo === "Ilimitado";
  const totales = cliente.paquete_activo
    ? PAQUETE_TOTALES[cliente.paquete_activo]
    : null;
  const restantes = cliente.sesiones_restantes;
  // Para barra de progreso necesitamos % usado.
  let usados: number | null = null;
  let progressPct = 0;
  if (
    hasPaquete &&
    !isIlimitado &&
    typeof totales === "number" &&
    typeof restantes === "number"
  ) {
    usados = totales - restantes;
    progressPct = Math.min(100, Math.max(0, (usados / totales) * 100));
  }

  const dias = daysUntil(cliente.paquete_vence);
  const venceSoon = hasPaquete && dias !== null && dias <= SOON_DAYS && dias >= 0;
  const vencido = hasPaquete && dias !== null && dias < 0;

  return (
    <Link
      href={`/clientes/${cliente.id}`}
      className={cn(
        "group flex items-stretch gap-3 p-3 sm:p-3.5 rounded-2xl bg-card border border-border shadow-sm",
        "hover:border-primary/30 hover:shadow-md active:scale-[0.99] transition-all duration-150",
        "focus:outline-none focus:ring-2 focus:ring-primary/30"
      )}
    >
      {/* Avatar iniciales */}
      <div className={cn(
        "shrink-0 w-11 h-11 sm:w-12 sm:h-12 rounded-xl grid place-items-center font-bold text-[14px] sm:text-[15px] tracking-tight",
        hasPaquete
          ? "bg-primary/10 text-primary"
          : "bg-muted text-muted-foreground"
      )}>
        {iniciales || "—"}
      </div>

      {/* Body */}
      <div className="flex-1 min-w-0">
        {/* Nombre + estado */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[14.5px] sm:text-[15px] font-semibold text-foreground truncate leading-tight">
              {nombreCompleto || cliente.email}
            </p>
            <p className="text-[12px] text-muted-foreground truncate mt-0.5">
              {cliente.email}
            </p>
          </div>
          <ChevronRight className="w-4 h-4 text-muted-foreground/60 shrink-0 mt-0.5 group-hover:text-primary group-hover:translate-x-0.5 transition-all" />
        </div>

        {/* Línea de paquete */}
        <div className="mt-2.5 flex items-center gap-2 flex-wrap">
          {!hasPaquete && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-muted text-muted-foreground text-[11.5px] font-semibold">
              Sin paquete activo
            </span>
          )}

          {hasPaquete && (
            <>
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-primary/10 text-primary text-[11.5px] font-bold tracking-tight">
                {cliente.paquete_activo}
              </span>

              {isIlimitado ? (
                <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-success">
                  <InfinityIcon className="w-3 h-3" /> Sin tope
                </span>
              ) : (
                typeof restantes === "number" && typeof totales === "number" && (
                  <span className="text-[11.5px] font-semibold text-foreground tabular-nums">
                    <span className={cn(
                      restantes === 0 ? "text-destructive" :
                      restantes <= 2 ? "text-warning" : "text-foreground"
                    )}>
                      {restantes}
                    </span>
                    <span className="text-muted-foreground">/{totales} restantes</span>
                  </span>
                )
              )}

              {(venceSoon || vencido) && (
                <span className={cn(
                  "inline-flex items-center gap-1 text-[11px] font-semibold",
                  vencido ? "text-destructive" : "text-warning"
                )}>
                  <AlertTriangle className="w-3 h-3" />
                  {formatVence(cliente.paquete_vence, dias)}
                </span>
              )}
            </>
          )}

          {/* Origen: de dónde viene el cliente (FitTune / Wellhub / TotalPass) */}
          <OrigenBadge origen={cliente.origen} />
        </div>

        {/* Barra de progreso (solo paquetes con tope) */}
        {hasPaquete && !isIlimitado && typeof totales === "number" && typeof usados === "number" && (
          <div className="mt-2.5">
            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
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
            {!venceSoon && !vencido && cliente.paquete_vence && (
              <p className="text-[10.5px] text-muted-foreground mt-1 font-medium">
                {formatVence(cliente.paquete_vence, dias)}
              </p>
            )}
          </div>
        )}
      </div>
    </Link>
  );
}
