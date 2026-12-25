import Image from "next/image";
import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { DemoBanner } from "@/components/demo-banner";

/**
 * Banner superior compartido por las 3 páginas (Bandeja, Agenda, Clientes).
 *
 * Antes cada página duplicaba este markup con diferencias sutiles (peso de la
 * tipografía, items a la derecha) y Agenda ni siquiera lo tenía → se veía
 * desalineado. Centralizarlo garantiza que el logo + "Force Studio" queden
 * IDÉNTICOS y a la misma altura en todas.
 *
 * La parte izquierda (logo + título) es fija. La derecha siempre incluye el
 * ThemeToggle; cada página puede inyectar acciones extra
 * (ej. estado del bot + campana en Bandeja) vía el prop `actions`, que se
 * renderizan ANTES del ThemeToggle.
 *
 * `userMenu` llega como slot y no se renderiza aquí dentro porque lee la
 * sesión en el servidor, y las tres páginas montan este header desde
 * componentes de cliente: importarlo aquí arrastraría next/headers al bundle
 * del browser y el build falla. Cada página pasa <UserMenu /> ya renderizado.
 */
export function AppHeader({
  actions,
  userMenu,
}: {
  actions?: ReactNode;
  userMenu?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-20 border-b border-border/60 bg-background/85 backdrop-blur-xl">
      <div className="mx-auto max-w-2xl px-4 sm:px-6">
        <div className="flex items-center justify-between h-14 sm:h-16">
          {/* Logo + título */}
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full overflow-hidden bg-black ring-2 ring-primary/20 shrink-0">
              <Image
                src="/logo_force.png"
                alt="Force"
                width={32}
                height={32}
                priority
                className="w-full h-full object-cover"
              />
            </div>
            <span className="text-[17px] font-extrabold tracking-[-0.01em] text-foreground">
              Force <span className="text-primary font-semibold">Studio</span>
            </span>
          </div>

          {/* Acciones */}
          <div className="flex items-center gap-1.5">
            {actions}
            <ThemeToggle />
            {userMenu}
          </div>
        </div>
      </div>
      <DemoBanner />
    </header>
  );
}
