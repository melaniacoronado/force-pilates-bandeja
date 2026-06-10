"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Inbox, Users, CalendarDays } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Bottom navigation estilo app nativa.
 *
 * Vive en RootLayout para que aparezca en todas las pantallas. Solo
 * pintamos sobre rutas que tienen sentido (/, /bandeja, /clientes y
 * /clientes/[id]) — en cualquier otra ruta nos auto-ocultamos para no
 * estorbar (ej: páginas de auth o errores futuras).
 *
 * Safe area: respetamos `env(safe-area-inset-bottom)` para que el barra
 * inferior no quede oculta detrás del home indicator en iPhone con notch.
 */
const NAV = [
  { href: "/bandeja",  label: "Bandeja",  icon: Inbox },
  { href: "/agenda",   label: "Agenda",   icon: CalendarDays },
  { href: "/clientes", label: "Clientes", icon: Users },
] as const;

function shouldShow(pathname: string): boolean {
  if (pathname === "/" || pathname === "") return true;
  return NAV.some((n) => pathname === n.href || pathname.startsWith(n.href + "/"));
}

function isActive(pathname: string, href: string): boolean {
  if (pathname === href) return true;
  return pathname.startsWith(href + "/");
}

export function BottomNav() {
  const pathname = usePathname() ?? "";
  if (!shouldShow(pathname)) return null;

  return (
    <nav
      className="fixed bottom-0 inset-x-0 z-30 border-t border-border/60 bg-background/95 backdrop-blur-xl"
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
      aria-label="Navegación principal"
    >
      <div className="mx-auto max-w-2xl px-2 sm:px-6">
        <div className="grid grid-cols-3 gap-1">
          {NAV.map(({ href, label, icon: Icon }) => {
            const active = isActive(pathname, href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex flex-col items-center justify-center gap-0.5 py-2 rounded-xl transition-all duration-150 active:scale-[0.96]",
                  active
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className={cn(
                  "w-[22px] h-[22px] transition-transform duration-200",
                  active && "scale-110"
                )} />
                <span className={cn(
                  "text-[10.5px] tracking-tight transition-all",
                  active ? "font-bold" : "font-semibold"
                )}>
                  {label}
                </span>
                {/* Indicador activo (dot) */}
                <span className={cn(
                  "block w-1 h-1 rounded-full transition-all",
                  active ? "bg-primary opacity-100" : "opacity-0"
                )} />
              </Link>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
