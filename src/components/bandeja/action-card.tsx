"use client";

import { useState, useEffect, useTransition } from "react";
import { toast } from "sonner";
import {
  User,
  CreditCard,
  CalendarDays,
  AlertCircle,
  Check,
  Loader2,
  CircleAlert,
  RefreshCw,
  X,
} from "lucide-react";
import {
  CLASSES,
  PACKAGES,
  PAYMENT_METHODS,
  type Package,
  type UiPaymentMethod,
  type ClassType,
} from "@/lib/catalog";
import type { PendingActionRow } from "@/lib/types";
import {
  confirmAction,
  discardAction,
  resolveClientByName,
  retryFitune,
  markDoneManually,
  type ClientMatch,
} from "@/app/bandeja/actions";
import { cn } from "@/lib/utils";

interface Props {
  action: PendingActionRow;
}

const TYPE_META: Record<
  string,
  {
    icon: React.ComponentType<{ className?: string }>;
    label: string;
    accent: string;
    iconBg: string;
    iconColor: string;
  }
> = {
  cliente: {
    icon: User,
    label: "Agregar cliente",
    accent: "bg-primary",
    iconBg: "bg-primary-soft dark:bg-primary-soft",
    iconColor: "text-primary",
  },
  membresia: {
    icon: CreditCard,
    label: "Agregar membresía",
    accent: "bg-gold",
    iconBg: "bg-gold-soft dark:bg-gold-soft",
    iconColor: "text-gold",
  },
  reserva: {
    icon: CalendarDays,
    label: "Reservar clase",
    accent: "bg-success",
    iconBg: "bg-success/10",
    iconColor: "text-success",
  },
};

export function ActionCard({ action }: Props) {
  const meta = TYPE_META[action.type];
  const Icon = meta.icon;
  const [isPending, startTransition] = useTransition();
  const [done, setDone] = useState<"confirmed" | "discarded" | null>(null);

  const [form, setForm] = useState<Record<string, string>>(() => {
    const data = (action.parsed_data ?? {}) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(data).map(([k, v]) => [k, v == null ? "" : String(v)])
    );
  });

  const [matches, setMatches] = useState<ClientMatch[] | null>(null);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [loadingMatches, setLoadingMatches] = useState(false);

  useEffect(() => {
    if (action.type === "cliente") return;
    const data = action.parsed_data as Record<string, unknown>;
    const name = typeof data.cliente_nombre === "string" ? data.cliente_nombre : "";
    if (!name.trim()) { setMatches([]); return; }
    setLoadingMatches(true);
    resolveClientByName(name).then((m) => {
      setMatches(m);
      setLoadingMatches(false);
      if (m.length === 1) setSelectedClientId(m[0].id);
    });
  }, [action]);

  function update(field: string, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  const selectedClient = matches?.find((m) => m.id === selectedClientId) ?? null;
  const reservaBlocked =
    action.type === "reserva" && selectedClient && !selectedClient.paquete_activo;

  const canConfirm = (() => {
    if (action.type === "cliente")
      return Boolean(form.nombre && form.apellido && form.email);
    if (action.type === "membresia")
      return Boolean(selectedClientId && form.paquete && form.precio && form.metodo_pago);
    if (action.type === "reserva")
      return Boolean(selectedClientId && form.clase && form.fecha && form.hora && !reservaBlocked);
    return false;
  })();

  async function onConfirm() {
    startTransition(async () => {
      let result: { ok: boolean; error?: string } | undefined;
      if (action.type === "cliente") {
        result = await confirmAction(action.id, {
          type: "cliente",
          nombre: form.nombre ?? "",
          apellido: form.apellido ?? "",
          email: form.email ?? "",
        });
      } else if (action.type === "membresia" && selectedClientId) {
        result = await confirmAction(action.id, {
          type: "membresia",
          cliente_id: selectedClientId,
          paquete: form.paquete as Package,
          precio: parseFloat(form.precio || "0"),
          metodo_pago: form.metodo_pago as UiPaymentMethod,
        });
      } else if (action.type === "reserva" && selectedClientId) {
        result = await confirmAction(action.id, {
          type: "reserva",
          cliente_id: selectedClientId,
          clase: form.clase as ClassType,
          fecha: form.fecha ?? "",
          hora: form.hora ?? "",
        });
      }
      if (result?.ok) {
        toast.success("Confirmado y enviado a FitTune");
        setDone("confirmed");
      } else {
        toast.error(result?.error ?? "Error desconocido");
      }
    });
  }

  async function onDiscard() {
    startTransition(async () => {
      const result = await discardAction(action.id);
      if (result.ok) {
        toast("Descartado");
        setDone("discarded");
      } else {
        toast.error(result.error ?? "Error");
      }
    });
  }

  if (action.status === "fitune_pending" && !done) {
    return (
      <RetryCard
        action={action}
        meta={meta}
        Icon={Icon}
        onDone={() => setDone("confirmed")}
      />
    );
  }

  if (done) {
    return (
      <article className="bg-card border border-border rounded-2xl px-5 py-3.5 flex items-center gap-3 opacity-40 transition-opacity duration-500">
        <div className={cn(
          "w-7 h-7 rounded-lg grid place-items-center flex-shrink-0",
          done === "confirmed" ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"
        )}>
          {done === "confirmed" ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
        </div>
        <div className="text-sm">
          <span className="font-medium text-foreground">
            {done === "confirmed" ? "Confirmado" : "Descartado"}
          </span>
          <span className="text-muted-foreground"> · {meta.label}</span>
        </div>
      </article>
    );
  }

  return (
    <article className="group bg-card border border-border rounded-2xl overflow-hidden relative transition-all duration-200 hover:border-primary/30 hover:shadow-[0_4px_24px_-8px_hsl(var(--primary)/0.15)]">
      {/* Left accent bar */}
      <div className={cn("absolute top-0 left-0 w-[3px] h-full rounded-l-2xl", meta.accent)} />

      <div className="pl-5 pr-5 pt-5 pb-4">
        {/* Card header */}
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className={cn("w-8 h-8 rounded-xl grid place-items-center flex-shrink-0", meta.iconBg, meta.iconColor)}>
              <Icon className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-[0.15em] text-muted-foreground font-medium leading-none">
                Acción detectada
              </div>
              <div className="text-[15px] font-semibold text-foreground mt-0.5 leading-tight">
                {meta.label}
              </div>
            </div>
          </div>
          <span className="text-[11px] text-muted-foreground tabular-nums flex-shrink-0 mt-0.5">
            {relativeTime(action.created_at)}
          </span>
        </div>

        {/* Raw message */}
        <div className="bg-primary-tint dark:bg-primary-tint border-l-[3px] border-primary/40 px-3.5 py-3 rounded-r-xl mb-4">
          <div className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground font-medium mb-1">
            Mensaje
          </div>
          <div className="font-serif italic text-[14px] sm:text-[15px] text-foreground/80 leading-snug">
            &ldquo;{action.raw_message}&rdquo;
          </div>
        </div>

        {/* Warnings */}
        {action.warnings && action.warnings.length > 0 && (
          <div className="flex items-start gap-2.5 bg-gold-soft dark:bg-gold-soft border border-gold/25 rounded-xl p-3 mb-4 text-sm">
            <AlertCircle className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
            <div className="text-foreground/80 text-[13px] leading-relaxed">
              {action.warnings.join(" · ")}
            </div>
          </div>
        )}

        {/* Client resolver */}
        {action.type !== "cliente" && (
          <ClientResolver
            loading={loadingMatches}
            matches={matches}
            selectedId={selectedClientId}
            onSelect={setSelectedClientId}
            rawNameFromMessage={String(
              (action.parsed_data as Record<string, unknown>).cliente_nombre ?? ""
            )}
          />
        )}

        {/* Forms */}
        {action.type === "cliente" && <ClienteForm form={form} update={update} />}
        {action.type === "membresia" && selectedClient && (
          <MembresiaForm form={form} update={update} />
        )}
        {action.type === "reserva" && selectedClient && (
          <ReservaForm form={form} update={update} />
        )}

        {/* Reserva sin paquete */}
        {reservaBlocked && (
          <div className="flex items-start gap-2.5 bg-destructive/8 dark:bg-destructive/10 border border-destructive/25 rounded-xl p-3 mt-4 text-sm">
            <CircleAlert className="w-4 h-4 text-destructive mt-0.5 flex-shrink-0" />
            <div className="text-foreground/80 text-[13px]">
              <strong>{selectedClient?.nombre} {selectedClient?.apellido}</strong> no tiene paquete activo.
              <span className="block text-muted-foreground mt-0.5">Crea una membresía antes de reservar.</span>
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-border bg-muted/20 dark:bg-muted/10">
        {action.type === "reserva" && selectedClient?.paquete_activo ? (
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground min-w-0">
            <div className="w-1.5 h-1.5 rounded-full bg-success flex-shrink-0" />
            <span className="truncate">
              <span className="text-foreground/70 font-medium">{selectedClient.paquete_activo}</span>
              {selectedClient.sesiones_restantes != null && (
                <> · {selectedClient.sesiones_restantes} restantes</>
              )}
            </span>
          </div>
        ) : (
          <div />
        )}

        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={onDiscard}
            disabled={isPending}
            className="h-8 px-3 text-[13px] text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-all duration-150 disabled:opacity-40"
          >
            Descartar
          </button>
          <button
            onClick={onConfirm}
            disabled={isPending || !canConfirm}
            className="h-8 px-4 text-[13px] font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-all duration-150 disabled:opacity-35 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
          >
            {isPending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            {isPending ? "Procesando..." : "Confirmar"}
          </button>
        </div>
      </div>
    </article>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Sub-components
// ──────────────────────────────────────────────────────────────────────────

function ClientResolver({
  loading,
  matches,
  selectedId,
  onSelect,
  rawNameFromMessage,
}: {
  loading: boolean;
  matches: ClientMatch[] | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  rawNameFromMessage: string;
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2.5 bg-muted/50 rounded-xl p-3 mb-4 text-[13px] text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
        Buscando cliente en FitTune…
      </div>
    );
  }

  if (!matches || matches.length === 0) {
    return (
      <div className="flex items-start gap-2.5 bg-destructive/8 dark:bg-destructive/10 border border-destructive/25 rounded-xl p-3 mb-4 text-[13px]">
        <CircleAlert className="w-4 h-4 text-destructive mt-0.5 flex-shrink-0" />
        <div className="text-foreground/80">
          <strong>No se encontró &ldquo;{rawNameFromMessage}&rdquo;</strong> en FitTune.
          <span className="block mt-0.5 text-muted-foreground text-[12px]">
            Crea el cliente primero y vuelve a intentar.
          </span>
        </div>
      </div>
    );
  }

  if (matches.length === 1) {
    const c = matches[0];
    return (
      <div className="flex items-center gap-3 bg-success/6 dark:bg-success/10 border border-success/20 rounded-xl p-3 mb-4">
        <div className="w-7 h-7 rounded-full bg-success/15 text-success grid place-items-center flex-shrink-0">
          <Check className="w-3.5 h-3.5" />
        </div>
        <div className="text-[13px] min-w-0">
          <div className="font-semibold text-foreground truncate">{c.nombre} {c.apellido}</div>
          <div className="text-muted-foreground text-[11px] truncate">{c.email}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-gold-soft dark:bg-gold-soft border border-gold/25 rounded-xl p-3 mb-4">
      <div className="flex items-center gap-2 mb-2.5">
        <CircleAlert className="w-4 h-4 text-gold flex-shrink-0" />
        <div className="text-[13px] font-medium text-foreground/85">
          {matches.length} clientes coinciden — ¿cuál es?
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        {matches.map((c) => (
          <label
            key={c.id}
            className={cn(
              "flex items-center gap-2.5 p-2.5 bg-card border rounded-xl cursor-pointer transition-all duration-150 text-[13px]",
              selectedId === c.id
                ? "border-primary ring-1 ring-primary/20"
                : "border-border hover:border-primary/40"
            )}
          >
            <input
              type="radio"
              checked={selectedId === c.id}
              onChange={() => onSelect(c.id)}
              className="accent-primary flex-shrink-0"
            />
            <div className="flex-1 min-w-0">
              <div className="font-medium text-foreground truncate">
                {c.nombre} {c.apellido}
              </div>
              <div className="text-[11px] text-muted-foreground truncate">
                {c.email}
                {" · "}
                {c.paquete_activo
                  ? `${c.paquete_activo}${c.sesiones_restantes != null ? ` (${c.sesiones_restantes})` : ""}`
                  : "Sin paquete"}
              </div>
            </div>
          </label>
        ))}
      </div>
    </div>
  );
}

function ClienteForm({
  form,
  update,
}: {
  form: Record<string, string>;
  update: (k: string, v: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <Field label="Nombre">
        <input
          value={form.nombre ?? ""}
          onChange={(e) => update("nombre", e.target.value)}
          placeholder="Ana"
          className="form-input smart-fill"
        />
      </Field>
      <Field label="Apellido">
        <input
          value={form.apellido ?? ""}
          onChange={(e) => update("apellido", e.target.value)}
          placeholder="García"
          className="form-input smart-fill"
        />
      </Field>
      <Field label="Email" full>
        <input
          type="email"
          value={form.email ?? ""}
          onChange={(e) => update("email", e.target.value)}
          placeholder="ana@ejemplo.com"
          className="form-input smart-fill"
        />
      </Field>
    </div>
  );
}

function MembresiaForm({
  form,
  update,
}: {
  form: Record<string, string>;
  update: (k: string, v: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <Field label="Paquete">
        <select
          value={form.paquete ?? ""}
          onChange={(e) => update("paquete", e.target.value)}
          className="form-input"
        >
          <option value="">— elige —</option>
          {PACKAGES.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </Field>
      <Field label="Precio (MXN)">
        <input
          type="number"
          value={form.precio ?? ""}
          onChange={(e) => update("precio", e.target.value)}
          placeholder="0"
          className="form-input"
        />
      </Field>
      <Field label="Método de pago" full>
        <select
          value={form.metodo_pago ?? ""}
          onChange={(e) => update("metodo_pago", e.target.value)}
          className="form-input"
        >
          <option value="">— elige —</option>
          {PAYMENT_METHODS.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </Field>
    </div>
  );
}

function ReservaForm({
  form,
  update,
}: {
  form: Record<string, string>;
  update: (k: string, v: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <Field label="Clase" full>
        <select
          value={form.clase ?? ""}
          onChange={(e) => update("clase", e.target.value)}
          className="form-input"
        >
          <option value="">— elige —</option>
          {CLASSES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Field>
      <Field label="Fecha">
        <input
          type="date"
          value={form.fecha ?? ""}
          onChange={(e) => update("fecha", e.target.value)}
          className="form-input"
        />
      </Field>
      <Field label="Hora">
        <input
          type="time"
          value={form.hora ?? ""}
          onChange={(e) => update("hora", e.target.value)}
          className="form-input"
        />
      </Field>
    </div>
  );
}

function Field({
  label,
  full,
  children,
}: {
  label: string;
  full?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex flex-col gap-1", full && "col-span-2")}>
      <label className="text-[10px] uppercase tracking-[0.1em] text-muted-foreground font-semibold">
        {label}
      </label>
      {children}
    </div>
  );
}

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return "ahora";
  if (min < 60) return `${min} min`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} h`;
  const days = Math.floor(hr / 24);
  return `${days} d`;
}

// ──────────────────────────────────────────────────────────────────────────
// RetryCard
// ──────────────────────────────────────────────────────────────────────────

function RetryCard({
  action,
  meta,
  Icon,
  onDone,
}: {
  action: PendingActionRow;
  meta: {
    icon: React.ComponentType<{ className?: string }>;
    label: string;
    accent: string;
    iconBg: string;
    iconColor: string;
  };
  Icon: React.ComponentType<{ className?: string }>;
  onDone: () => void;
}) {
  const [isPending, startTransition] = useTransition();

  function onRetry() {
    startTransition(async () => {
      const result = await retryFitune(action.id);
      if (result.ok) {
        toast.success("FitTune procesó la acción");
        onDone();
      } else {
        toast.error(result.error ?? "Reintento falló");
      }
    });
  }

  function onManual() {
    startTransition(async () => {
      const result = await markDoneManually(action.id);
      if (result.ok) {
        toast("Marcado como hecho manualmente");
        onDone();
      } else {
        toast.error(result.error ?? "Error");
      }
    });
  }

  return (
    <article className="bg-card border border-destructive/30 rounded-2xl overflow-hidden relative transition-all duration-200">
      <div className={cn("absolute top-0 left-0 w-[3px] h-full rounded-l-2xl", meta.accent)} />

      <div className="pl-5 pr-5 pt-5 pb-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className={cn("w-8 h-8 rounded-xl grid place-items-center flex-shrink-0", meta.iconBg, meta.iconColor)}>
              <Icon className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-[0.15em] text-destructive font-semibold leading-none">
                Pendiente en FitTune
              </div>
              <div className="text-[15px] font-semibold text-foreground mt-0.5">
                {meta.label}
              </div>
            </div>
          </div>
          <span className="text-[11px] text-muted-foreground flex-shrink-0 mt-0.5">
            {relativeTime(action.created_at)}
          </span>
        </div>

        {/* Raw message */}
        <div className="bg-primary-tint dark:bg-primary-tint border-l-[3px] border-primary/40 px-3.5 py-3 rounded-r-xl mb-4">
          <div className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground font-medium mb-1">
            Mensaje original
          </div>
          <div className="font-serif italic text-[14px] sm:text-[15px] text-foreground/80 leading-snug">
            &ldquo;{action.raw_message}&rdquo;
          </div>
        </div>

        {/* Error info */}
        <div className="flex items-start gap-2.5 bg-destructive/8 dark:bg-destructive/10 border border-destructive/25 rounded-xl p-3 text-[13px]">
          <CircleAlert className="w-4 h-4 text-destructive mt-0.5 flex-shrink-0" />
          <div className="text-foreground/85">
            <strong>FitTune no procesó esto.</strong>
            <span className="block mt-0.5 text-foreground/60 text-[12px]">
              Lo local (Supabase) sí quedó guardado — solo falta sincronizar con FitTune.
            </span>
            {action.fitune_error && (
              <span className="block mt-2 text-[11px] text-muted-foreground font-mono break-all bg-muted/50 rounded-lg px-2 py-1.5">
                {action.fitune_error}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border bg-muted/20 dark:bg-muted/10">
        <button
          onClick={onManual}
          disabled={isPending}
          className="h-8 px-3 text-[13px] text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-all duration-150 disabled:opacity-40"
        >
          Hecho a mano
        </button>
        <button
          onClick={onRetry}
          disabled={isPending}
          className="h-8 px-4 text-[13px] font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-all duration-150 disabled:opacity-35 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
        >
          {isPending ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}
          {isPending ? "Reintentando..." : "Reintentar"}
        </button>
      </div>
    </article>
  );
}
