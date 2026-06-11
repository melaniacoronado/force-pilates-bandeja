"use client";

/**
 * Chip de "de dónde viene" un cliente/reserva: FitTune / Wellhub / TotalPass.
 * Wellhub y TotalPass usan su logo real (public/wellhub.png, public/totalpass.png).
 * FitTune (canal propio del estudio) usa un monograma azul.
 * Reusable en la lista de clientes, el detalle y la agenda.
 */

import { originLabel } from "@/lib/catalog";
import { cn } from "@/lib/utils";

interface Brand {
  logo?: string; // ruta en /public
  bg: string;
  fg: string;
  mark: string;
}

const BRANDS: Record<string, Brand> = {
  FitTune: { bg: "#2563EB", fg: "#FFFFFF", mark: "F" },
  Wellhub: { logo: "/wellhub.png", bg: "#E5285E", fg: "#FFFFFF", mark: "W" },
  TotalPass: { logo: "/totalpass.png", bg: "#0B0B0C", fg: "#22E08A", mark: "TP" },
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
      {b.logo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={b.logo}
          alt=""
          aria-hidden="true"
          className="h-[15px] w-[15px] shrink-0 rounded-[4px] object-cover"
        />
      ) : (
        <span
          style={{ backgroundColor: b.bg, color: b.fg }}
          className="inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-[4px] px-1 text-[8.5px] font-bold leading-none tracking-tight"
          aria-hidden="true"
        >
          {b.mark}
        </span>
      )}
      {label}
    </span>
  );
}
