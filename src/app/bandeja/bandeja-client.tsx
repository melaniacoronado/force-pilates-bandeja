"use client";

import { useEffect, useMemo, useState } from "react";
import { Bell } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { ActionCard } from "@/components/bandeja/action-card";
import type { PendingActionRow } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Counts {
  cliente: number;
  membresia: number;
  reserva: number;
  total: number;
}

interface Props {
  initialActions: PendingActionRow[];
  initialCounts: Counts;
}

type Filter = "all" | "cliente" | "membresia" | "reserva";

export function BandejaClient({ initialActions, initialCounts }: Props) {
  // 🔍 Diagnóstico — visible en browser console (F12 → Console)
  console.log("[BandejaClient] initialActions recibidos:", initialActions?.length ?? "undefined", initialActions);

  const [actions, setActions] = useState<PendingActionRow[]>(initialActions);
  const [filter, setFilter] = useState<Filter>("all");

  // Realtime: suscribirse a cambios en pending_actions
  useEffect(() => {
    const supabase = createClient();
    console.log("[Realtime] mounting subscription...");

    const channel = supabase
      .channel("pending_actions_changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "pending_actions" },
        (payload) => {
          console.log("[Realtime] event received:", payload.eventType, payload);

          if (payload.eventType === "INSERT") {
            const row = payload.new as PendingActionRow;
            if (row.status === "pending") {
              setActions((prev) => [row, ...prev]);
              if (Notification.permission === "granted") {
                new Notification("Nueva acción pendiente", {
                  body: `${row.type} · ${row.raw_message.slice(0, 60)}`,
                });
              }
            }
          } else if (payload.eventType === "UPDATE") {
            const row = payload.new as PendingActionRow;
            setActions((prev) =>
              row.status === "pending"
                ? prev.map((a) => (a.id === row.id ? row : a))
                : prev.filter((a) => a.id !== row.id)
            );
          } else if (payload.eventType === "DELETE") {
            const old = payload.old as PendingActionRow;
            setActions((prev) => prev.filter((a) => a.id !== old.id));
          }
        }
      )
      .subscribe((status, err) => {
        console.log("[Realtime] subscribe status:", status);
        if (err) console.error("[Realtime] subscribe error:", err);
      });

    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }

    return () => {
      console.log("[Realtime] unmounting subscription");
      supabase.removeChannel(channel);
    };
  }, []);

  // Counts derivados del estado actual
  const counts = useMemo<Counts>(() => {
    return actions.reduce(
      (acc, a) => {
        acc[a.type as keyof Counts] = (acc[a.type as keyof Counts] ?? 0) + 1;
        acc.total++;
        return acc;
      },
      { cliente: 0, membresia: 0, reserva: 0, total: 0 } as Counts
    );
  }, [actions]);

  const filtered = useMemo(
    () => (filter === "all" ? actions : actions.filter((a) => a.type === filter)),
    [actions, filter]
  );

  return (
    <div className="container mx-auto max-w-4xl px-6 py-10">
      {/* 🔍 DEBUG TEMPORAL — borrar después */}
      <div className="fixed bottom-4 right-4 z-50 bg-black text-white text-xs rounded-lg px-3 py-2 font-mono shadow-xl">
        SSR props: {initialActions.length} | state: {actions.length}
      </div>
      {/* TOP BAR */}
      <header className="flex items-center justify-between pb-6 border-b border-border mb-8">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-primary text-primary-foreground grid place-items-center font-bold text-sm tracking-widest">
            F
          </div>
          <div>
            <div className="font-serif text-[22px] text-primary leading-none tracking-wide">
              FORCE
            </div>
            <div className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground mt-1">
              Bandeja de acciones
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <ConnectionStatus />
          <button
            className="w-9 h-9 rounded-lg border border-border text-muted-foreground hover:text-primary hover:border-primary-soft hover:bg-primary-tint grid place-items-center transition relative"
            title="Notificaciones"
          >
            <Bell className="w-4 h-4" />
            {counts.total > 0 && (
              <span className="absolute -top-1 -right-1 bg-gold text-white text-[10px] font-bold w-[18px] h-[18px] rounded-full grid place-items-center border-2 border-background">
                {counts.total}
              </span>
            )}
          </button>
          <div className="w-9 h-9 rounded-full bg-primary-soft text-primary grid place-items-center font-semibold text-sm">
            F
          </div>
        </div>
      </header>

      {/* HERO */}
      <section className="mb-7">
        <h1 className="font-serif text-5xl leading-[1.05] text-foreground tracking-tight">
          Hola, <em className="text-primary not-italic font-serif italic">Fátima</em>
        </h1>
        <p className="mt-2.5 text-muted-foreground max-w-xl">
          {counts.total > 0 ? (
            <>
              Tienes{" "}
              <strong className="text-primary">
                {counts.total}{" "}
                {counts.total === 1 ? "acción pendiente" : "acciones pendientes"}
              </strong>{" "}
              de los mensajes que reenviaste al bot. Revisa, edita lo necesario y
              confirma para que se ejecuten en FitTune.
            </>
          ) : (
            "Estás al día — no hay acciones pendientes. Reenvía mensajes al bot para que aparezcan aquí."
          )}
        </p>
      </section>

      {/* TABS */}
      <nav className="flex gap-1 bg-card border border-border rounded-2xl p-1.5 mb-6 sticky top-4 z-10 backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <FilterTab
          active={filter === "all"}
          onClick={() => setFilter("all")}
          label="Todos"
          count={counts.total}
        />
        <FilterTab
          active={filter === "cliente"}
          onClick={() => setFilter("cliente")}
          label="Clientes"
          count={counts.cliente}
        />
        <FilterTab
          active={filter === "membresia"}
          onClick={() => setFilter("membresia")}
          label="Membresías"
          count={counts.membresia}
        />
        <FilterTab
          active={filter === "reserva"}
          onClick={() => setFilter("reserva")}
          label="Reservas"
          count={counts.reserva}
        />
      </nav>

      {/* FEED */}
      {filtered.length === 0 ? (
        <div className="bg-card border border-dashed border-border rounded-2xl p-12 text-center">
          <div className="font-serif italic text-4xl text-gold mb-2">∅</div>
          <p className="text-muted-foreground">
            {actions.length === 0
              ? "Sin acciones pendientes. Estás al día."
              : "No hay acciones de este tipo."}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {filtered.map((action) => (
            <ActionCard key={action.id} action={action} />
          ))}
        </div>
      )}
    </div>
  );
}

function FilterTab({
  active,
  onClick,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex-1 inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-[13px] font-medium transition",
        active
          ? "bg-primary text-primary-foreground"
          : "text-muted-foreground hover:text-foreground"
      )}
    >
      {label}
      <span
        className={cn(
          "px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums",
          active ? "bg-white/20" : "bg-muted text-muted-foreground"
        )}
      >
        {count}
      </span>
    </button>
  );
}

function ConnectionStatus() {
  return (
    <div className="hidden sm:flex items-center gap-2">
      <div className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
      <div className="text-xs text-muted-foreground">
        Bot <strong className="text-foreground/70 font-medium">conectado</strong>
      </div>
    </div>
  );
}
