"use client";

/**
 * Chip de "de dónde viene" un cliente/reserva: FitTune / Wellhub / TotalPass.
 * Usa un monograma con el color de cada marca (más limpio que los logos):
 *   FitTune → azul "F", Wellhub → magenta "W", TotalPass → "TP" verde sobre negro.
 * Reusable en la lista de clientes, el detalle y la agenda.
 */

import { originLabel } from "@/lib/catalog";
import { cn } from "@/lib/utils";

interface Brand {
  bg: string;
  fg: string;
  mark: string;
}

const BRANDS: Record<string, Brand> = {
  FitTune: { bg: "#2563EB", fg: "#FFFFFF", mark: "F" },
  Wellhub: { bg: "#E5285E", fg: "#FFFFFF", mark: "W" },
  TotalPass: { bg: "#0B0B0C", fg: "#22E08A", mark: "TP" },
};

export function OrigenBadge({
  origen,
  className,
}: {
  origen: string | null | undefined;
  className?: string;
}) {
  const label = originLabel(origen);
  if (!label) return null;
  const b: Brand = BRANDS[label] ?? {
    bg: "#888780",
    fg: "#FFFFFF",
    mark: label.slice(0, 1),
  };

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md bg-muted px-1.5 py-0.5",
        "text-[11px] font-semibold text-muted-foreground",
        className
      )}
    >
      <span
        style={{ backgroundColor: b.bg, color: b.fg }}
        className="inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-[4px] px-1 text-[8.5px] font-bold leading-none tracking-tight"
        aria-hidden="true"
      >
        {b.mark}
      </span>
      {label}
    </span>
  );
}
