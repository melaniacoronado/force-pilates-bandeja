"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

/**
 * Toggle de tema claro/oscuro. Lee/escribe `theme` en localStorage y
 * toggles la clase `dark` en <html>. El bootstrap inline en layout.tsx
 * setea la clase ANTES de hidratar para evitar el flash blanco.
 */
export function ThemeToggle() {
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
    const value = next ? "dark" : "light";
    localStorage.setItem("theme", value);
    // Cookie para que el SERVIDOR renderice la clase `dark` en <html> y React
    // no la borre al re-renderizar (refresh / navegación). 1 año.
    document.cookie = `theme=${value}; path=/; max-age=31536000; SameSite=Lax`;
  }

  // Placeholder del mismo tamaño durante SSR para no causar layout shift.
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
