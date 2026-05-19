"use client";

import { useEffect, useState } from "react";
import { X, ChevronsLeft, ChevronsRight } from "lucide-react";

/**
 * Banner sutil que enseña los gestos de swipe la primera vez que Fátima abre
 * /bandeja con acciones disponibles. Persiste el dismiss en localStorage para
 * no estorbar después.
 *
 * Por qué localStorage y no Supabase: es preferencia de UI puramente local —
 * si Fátima cambia de iPhone vale la pena que vuelva a ver el hint una vez.
 */

const FLAG_KEY = "force_bandeja_swipe_hint_dismissed_v1";

export function SwipeHint() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const dismissed = window.localStorage.getItem(FLAG_KEY);
      if (!dismissed) setShow(true);
    } catch {
      // Storage bloqueado (modo privado) — no mostrar para no molestar.
    }
  }, []);

  function dismiss() {
    setShow(false);
    try {
      window.localStorage.setItem(FLAG_KEY, "1");
    } catch {
      /* noop */
    }
  }

  if (!show) return null;

  return (
    <div
      className="
        mb-3 flex items-center gap-3 px-3.5 py-2.5
        bg-primary-soft dark:bg-primary-soft
        border border-primary/20 rounded-2xl
        animate-fade-slide-in
      "
      role="note"
    >
      <div className="flex items-center gap-1 shrink-0 text-primary">
        <ChevronsRight className="w-4 h-4" />
        <ChevronsLeft className="w-4 h-4 -ml-1.5" />
      </div>
      <p className="text-[12px] leading-snug text-foreground/80 flex-1">
        <strong className="text-foreground">Tip:</strong>{" "}
        desliza una card{" "}
        <span className="text-success font-semibold">→ para confirmar</span>{" "}
        o{" "}
        <span className="text-destructive font-semibold">← para descartar</span>.
      </p>
      <button
        onClick={dismiss}
        aria-label="Cerrar tip"
        className="
          w-7 h-7 rounded-lg grid place-items-center shrink-0
          text-muted-foreground hover:text-foreground hover:bg-background/60
          transition-colors duration-150
        "
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
