"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * SwipeableCard — wrapper que añade gestos de swipe-to-action sobre cualquier card.
 *
 * Por qué pointer events nativos y no una lib (framer-motion / react-swipeable):
 *   - El proyecto no tiene framer-motion ni gestures; la lib pesaría más que la
 *     implementación, y necesitamos control fino sobre directional lock + ignore
 *     de inputs/selects para no romper la edición de los forms dentro de la card.
 *
 * Reglas del gesto:
 *   - Los primeros 8px de movimiento detectan dirección. Vertical → la página
 *     scrollea normal y este wrapper no toca el gesto. Horizontal → capturamos
 *     pointer y traducimos la card.
 *   - Threshold de commit: 110px. Past threshold + release → onSwipeLeft/Right
 *     se dispara y la card hace fly-off temporal. Below → snap back.
 *   - Si `rightDisabled` (ej. !canConfirm), el drag a la derecha aplica
 *     resistencia (0.35x) y el reveal layer se pinta en gris con label de hint.
 *     El callback `onSwipeRight` NO se llama en ese caso aunque pase el threshold.
 *   - Inputs / selects / textareas / botones / labels / anchors dentro de la
 *     card NO inician el gesto (pointerdown se ignora). Eso permite que Fátima
 *     siga editando el form sin que el swipe se cuele.
 */

interface Props {
  children: ReactNode;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  /** Cuando true, el swipe a la derecha está bloqueado (forms incompletos). */
  rightDisabled?: boolean;
  /** Label que se muestra en el reveal layer cuando rightDisabled. */
  rightDisabledLabel?: string;
  /** Label del reveal layer derecho (default: "Confirmar"). */
  rightLabel?: string;
  /** Label del reveal layer izquierdo (default: "Descartar"). */
  leftLabel?: string;
  /** Color del reveal layer derecho: "success" (verde) o "primary" (azul). */
  rightTone?: "success" | "primary";
  /** Color del reveal layer izquierdo: "destructive" (rojo) o "muted" (gris). */
  leftTone?: "destructive" | "muted";
  /** Cuando true, el wrapper ignora todos los gestos (ej. mientras hay pending). */
  disabled?: boolean;
  /** Callback opcional cuando se intenta swipe derecha estando rightDisabled.
   *  Útil para mostrar un toast con la razón. */
  onRightDisabledAttempt?: () => void;
  /** Callback opcional el primer swipe completo del usuario.
   *  El padre lo usa para dismiss del hint de onboarding. */
  onAnySwipeCommit?: () => void;
}

const COMMIT_PX = 110;
const LOCK_PX = 8;
const MAX_DRAG = 200;
const FLY_OFF_MS = 240;

export function SwipeableCard({
  children,
  onSwipeLeft,
  onSwipeRight,
  rightDisabled = false,
  rightDisabledLabel = "Completa los datos",
  rightLabel = "Confirmar",
  leftLabel = "Descartar",
  rightTone = "success",
  leftTone = "destructive",
  disabled = false,
  onRightDisabledAttempt,
  onAnySwipeCommit,
}: Props) {
  const [dx, setDx] = useState(0);
  const [committing, setCommitting] = useState<"left" | "right" | null>(null);
  const isDraggingRef = useRef(false);
  const startX = useRef(0);
  const startY = useRef(0);
  const direction = useRef<"horizontal" | "vertical" | null>(null);
  const lastDxRef = useRef(0);
  const pointerIdRef = useRef<number | null>(null);

  const reset = useCallback(() => {
    isDraggingRef.current = false;
    direction.current = null;
    pointerIdRef.current = null;
    lastDxRef.current = 0;
    setDx(0);
  }, []);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (disabled || committing) return;
    // No iniciar drag desde controles interactivos — deja al usuario editar el form.
    const target = e.target as HTMLElement;
    if (target.closest("input, select, textarea, button, label, a, [data-no-swipe]")) {
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;
    startX.current = e.clientX;
    startY.current = e.clientY;
    direction.current = null;
    pointerIdRef.current = e.pointerId;
    isDraggingRef.current = true;
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!isDraggingRef.current) return;
    if (pointerIdRef.current !== null && pointerIdRef.current !== e.pointerId) return;

    const ddx = e.clientX - startX.current;
    const ddy = e.clientY - startY.current;

    if (direction.current === null) {
      if (Math.abs(ddx) < LOCK_PX && Math.abs(ddy) < LOCK_PX) return;
      direction.current = Math.abs(ddx) > Math.abs(ddy) ? "horizontal" : "vertical";
      if (direction.current === "horizontal") {
        try {
          (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
        } catch {
          // ignore (algunos navegadores fallan en capture si ya se perdió el pointer)
        }
      }
    }

    if (direction.current !== "horizontal") return;

    let next = ddx;
    if (next > 0 && rightDisabled) next = next * 0.35;
    if (next > MAX_DRAG) next = MAX_DRAG;
    if (next < -MAX_DRAG) next = -MAX_DRAG;
    lastDxRef.current = next;
    setDx(next);
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!isDraggingRef.current) return;
    const final = lastDxRef.current;
    const wasHorizontal = direction.current === "horizontal";
    reset();

    if (!wasHorizontal) return;

    try {
      (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
    } catch {
      /* noop */
    }

    if (final >= COMMIT_PX) {
      if (rightDisabled) {
        onRightDisabledAttempt?.();
        return;
      }
      if (onSwipeRight) {
        setCommitting("right");
        onAnySwipeCommit?.();
        window.setTimeout(() => {
          onSwipeRight();
        }, FLY_OFF_MS);
      }
    } else if (final <= -COMMIT_PX) {
      if (onSwipeLeft) {
        setCommitting("left");
        onAnySwipeCommit?.();
        window.setTimeout(() => {
          onSwipeLeft();
        }, FLY_OFF_MS);
      }
    }
  }

  // Progreso normalizado 0..1 para colorear el reveal layer.
  const rightProgress = Math.max(0, Math.min(1, dx / COMMIT_PX));
  const leftProgress = Math.max(0, Math.min(1, -dx / COMMIT_PX));
  const committedRight = committing === "right";
  const committedLeft = committing === "left";

  // Colores del reveal — saturan al pasar threshold.
  const rightBg =
    rightDisabled
      ? "bg-muted/80"
      : rightTone === "primary"
      ? rightProgress >= 1 || committedRight
        ? "bg-primary"
        : "bg-primary/55"
      : rightProgress >= 1 || committedRight
      ? "bg-success"
      : "bg-success/55";

  const leftBg =
    leftTone === "muted"
      ? "bg-muted/80"
      : leftProgress >= 1 || committedLeft
      ? "bg-destructive"
      : "bg-destructive/55";

  const showRightReveal = dx > 0 || committedRight;
  const showLeftReveal = dx < 0 || committedLeft;

  const translateX =
    committedLeft ? -Math.max(MAX_DRAG + 100, 360)
    : committedRight ? Math.max(MAX_DRAG + 100, 360)
    : dx;

  const isDraggingNow = isDraggingRef.current && direction.current === "horizontal";

  return (
    <div className="relative select-none touch-pan-y">
      {/* Reveal — derecha (Confirmar) */}
      {showRightReveal && (
        <div
          className={cn(
            "absolute inset-0 flex items-center justify-start pl-5 rounded-2xl text-white",
            "transition-colors duration-150",
            rightBg,
            rightDisabled && "text-muted-foreground"
          )}
          aria-hidden="true"
        >
          <Check className="w-5 h-5 mr-2 shrink-0" />
          <span className="text-[12px] font-bold uppercase tracking-[0.12em]">
            {rightDisabled ? rightDisabledLabel : rightLabel}
          </span>
        </div>
      )}

      {/* Reveal — izquierda (Descartar) */}
      {showLeftReveal && (
        <div
          className={cn(
            "absolute inset-0 flex items-center justify-end pr-5 rounded-2xl text-white",
            "transition-colors duration-150",
            leftBg,
            leftTone === "muted" && "text-muted-foreground"
          )}
          aria-hidden="true"
        >
          <span className="text-[12px] font-bold uppercase tracking-[0.12em]">
            {leftLabel}
          </span>
          <X className="w-5 h-5 ml-2 shrink-0" />
        </div>
      )}

      {/* Capa arrastrable */}
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="relative will-change-transform"
        style={{
          transform: `translateX(${translateX}px)`,
          transition: isDraggingNow
            ? "none"
            : `transform ${FLY_OFF_MS}ms cubic-bezier(0.32, 0.72, 0, 1)`,
          opacity: committing ? 0 : 1,
        }}
      >
        {children}
      </div>
    </div>
  );
}
