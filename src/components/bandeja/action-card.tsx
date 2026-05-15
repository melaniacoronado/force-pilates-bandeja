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
  { icon: React.ComponentType<{ className?: string }>; label: string; accent: string }
> = {
  cliente: { icon: User, label: "Agregar cliente", accent: "bg-primary" },
  membresia: { icon: CreditCard, label: "Agregar membresía", accent: "bg-gold" },
  reserva: { icon: CalendarDays, label: "Reservar clase", accent: "bg-success" },
};

export function ActionCard({ action }: Props) {
  const Icon = TYPE_META[action.type].icon;
  const meta = TYPE_META[action.type];
  const [isPending, startTransition] = useTransition();
  const [done, setDone] = useState<"confirmed" | "discarded" | null>(null);

  const [form, setForm] = useState<Record<string, string>>(() => {
    const data = (action.parsed_data ?? {}) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(data).map(([k, v]) => [k, v == null ? "" : String(v)])
    );
  });

  // Resolver state — solo se usa para membresia/reserva
  const [matches, setMatches] = useState<ClientMatch[] | null>(null);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [loadingMatches, setLoadingMatches] = useState(false);

  // Auto-resolver al montar (solo si es membresía o reserva)
  useEffect(() => {
    if (action.type === "cliente") return;
    const data = action.parsed_data as Record<string, unknown>;
    const name = typeof data.cliente_nombre === "string" ? data.cliente_nombre : "";
    if (!name.trim()) {
      setMatches([]);
      return;
    }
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

  const selectedClient =
    matches?.find((m) => m.id === selectedClientId) ?? null;

  // Para reserva: bloqueado si el cliente seleccionado no tiene paquete activo
  const reservaBlocked =
    action.type === "reserva" && selectedClient && !selectedClient.paquete_activo;

  // Validación del confirm button
  const canConfirm = (() => {
    if (action.type === "cliente") {
      return Boolean(form.nombre && form.apellido && form.email);
    }
    if (action.type === "membresia") {
      return Boolean(
        selectedClientId && form.paquete && form.precio && form.metodo_pago
      );
    }
    if (action.type === "reserva") {
      return Boolean(
        selectedClientId && form.clase && form.fecha && form.hora && !reservaBlocked
      );
    }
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
        toast.success("Confirmado y enviado");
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

  // Vista especial para rows en estado fitune_pending — guardó OK en Supabase
  // pero FitTune falló (sesión expirada, Cloudflare, etc). Mostramos error +
  // opciones de Reintentar / Marcar como hecho a mano.
  if (action.status === "fitune_pending" && !done) {
    return (
      <RetryCard
        action={action}
        meta={meta}
        Icon={Icon}
        onDone={(kind) => setDone(kind === "retried" ? "confirmed" : "confirmed")}
      />
    );
  }

  if (done) {
    return (
      <article className="bg-card border border-border rounded-2xl px-6 py-4 transition-opacity duration-300 opacity-50 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-success/10 text-success grid place-items-center">
            <Check className="w-4 h-4" />
          </div>
          <div>
            <div className="text-sm font-medium">
              {done === "confirmed" ? "Acción confirmada" : "Acción descartada"}
            </div>
            <div className="text-xs text-muted-foreground">{meta.label}</div>
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className="bg-card border border-border rounded-2xl p-6 relative overflow-hidden hover:shadow-[0_8px_30px_-16px_rgba(17,17,132,0.18)] hover:border-primary-soft transition">
      <div className={cn("absolute top-0 left-0 w-[3px] h-full", meta.accent)} />

      <div className="flex items-start justify-between gap-4 mb-4">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "w-8 h-8 rounded-lg grid place-items-center",
              action.type === "cliente" && "bg-primary-soft text-primary",
              action.type === "membresia" && "bg-gold-soft text-gold",
              action.type === "reserva" && "bg-success/10 text-success"
            )}
          >
            <Icon className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground font-medium leading-none">
              Acción detectada
            </div>
            <div className="text-[15px] font-semibold text-foreground mt-1">
              {meta.label}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">{relativeTime(action.created_at)}</span>
        </div>
      </div>

      <div className="bg-primary-tint border-l-2 border-primary-soft px-4 py-3 rounded-r-lg mb-5">
        <div className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground font-medium mb-1">
          Mensaje reenviado
        </div>
        <div className="font-serif italic text-base text-foreground/80">
          &ldquo;{action.raw_message}&rdquo;
        </div>
      </div>

      {action.warnings && action.warnings.length > 0 && (
        <div className="flex items-start gap-3 bg-gold-soft border border-gold/30 rounded-lg p-3 mb-4 text-sm">
          <AlertCircle className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
          <div className="text-foreground/80">{action.warnings.join(" · ")}</div>
        </div>
      )}

      {/* Resolver de cliente (membresía + reserva) */}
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

      {/* Form por tipo */}
      {action.type === "cliente" && <ClienteForm form={form} update={update} />}
      {action.type === "membresia" && selectedClient && (
        <MembresiaForm form={form} update={update} />
      )}
      {action.type === "reserva" && selectedClient && (
        <ReservaForm form={form} update={update} />
      )}

      {/* Bloqueo de reserva sin paquete */}
      {reservaBlocked && (
        <div className="flex items-start gap-3 bg-destructive/10 border border-destructive/30 rounded-lg p-3 mt-4 text-sm">
          <CircleAlert className="w-4 h-4 text-destructive mt-0.5 flex-shrink-0" />
          <div className="text-foreground/80">
            <strong>{selectedClient?.nombre} {selectedClient?.apellido} no tiene paquete activo.</strong>
            <span className="block mt-0.5">
              Crea una membresía antes de reservar.
            </span>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-4 mt-4 border-t border-border">
        {/* Status del paquete (reserva) */}
        {action.type === "reserva" && selectedClient?.paquete_activo && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <div className="w-1.5 h-1.5 rounded-full bg-success" />
            <span>
              Paquete: <strong className="text-foreground/70 font-medium">{selectedClient.paquete_activo}</strong>
              {selectedClient.sesiones_restantes != null && (
                <> · {selectedClient.sesiones_restantes} restantes</>
              )}
            </span>
          </div>
        )}
        <div className="flex gap-2 ml-auto">
          <button
            onClick={onDiscard}
            disabled={isPending}
            className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition disabled:opacity-50"
          >
            Descartar
          </button>
          <button
            onClick={onConfirm}
            disabled={isPending || !canConfirm}
            className="px-4 py-2 text-sm font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-2"
          >
            <Check className="w-3.5 h-3.5" />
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
      <div className="flex items-center gap-2 bg-muted/50 rounded-lg p-3 mb-4 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" />
        Buscando cliente...
      </div>
    );
  }

  if (!matches || matches.length === 0) {
    return (
      <div className="flex items-start gap-3 bg-destructive/10 border border-destructive/30 rounded-lg p-3 mb-4 text-sm">
        <CircleAlert className="w-4 h-4 text-destructive mt-0.5 flex-shrink-0" />
        <div className="text-foreground/80">
          <strong>No se encontró cliente con &ldquo;{rawNameFromMessage}&rdquo;.</strong>
          <span className="block mt-0.5 text-muted-foreground">
            Crea el cliente primero (puedes reenviar al bot un mensaje tipo &ldquo;Agrega a {rawNameFromMessage}, correo X&rdquo;) y vuelve a intentar.
          </span>
        </div>
      </div>
    );
  }

  if (matches.length === 1) {
    const c = matches[0];
    return (
      <div className="bg-success/5 border border-success/20 rounded-lg p-3 mb-4 flex items-center gap-3">
        <div className="w-7 h-7 rounded-full bg-success/15 text-success grid place-items-center flex-shrink-0">
          <Check className="w-3.5 h-3.5" />
        </div>
        <div className="text-sm">
          <div className="font-medium text-foreground">{c.nombre} {c.apellido}</div>
          <div className="text-xs text-muted-foreground">{c.email}</div>
        </div>
      </div>
    );
  }

  // Múltiples matches → radio
  return (
    <div className="bg-gold-soft border border-gold/30 rounded-lg p-3 mb-4">
      <div className="flex items-start gap-2 mb-2">
        <CircleAlert className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
        <div className="text-sm font-medium text-foreground/85">
          Hay {matches.length} clientes que coinciden. ¿Cuál es?
        </div>
      </div>
      <div className="flex flex-col gap-1.5 mt-2">
        {matches.map((c) => (
          <label
            key={c.id}
            className={cn(
              "flex items-center gap-2.5 p-2.5 bg-card border rounded-lg cursor-pointer transition text-sm",
              selectedId === c.id
                ? "border-primary ring-1 ring-primary/20"
                : "border-border hover:border-primary/50"
            )}
          >
            <input
              type="radio"
              checked={selectedId === c.id}
              onChange={() => onSelect(c.id)}
              className="accent-primary"
            />
            <div className="flex-1">
              <div className="font-medium text-foreground">
                {c.nombre} {c.apellido}
              </div>
              <div className="text-xs text-muted-foreground">
                {c.email}
                {" · "}
                {c.paquete_activo
                  ? `Paquete: ${c.paquete_activo}${
                      c.sesiones_restantes != null
                        ? ` (${c.sesiones_restantes} restantes)`
                        : ""
                    }`
                  : "Sin paquete activo"}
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
    <div className="grid grid-cols-2 gap-3">
      <Field label="Nombre">
        <input
          value={form.nombre ?? ""}
          onChange={(e) => update("nombre", e.target.value)}
          className="form-input smart-fill"
        />
      </Field>
      <Field label="Apellido">
        <input
          value={form.apellido ?? ""}
          onChange={(e) => update("apellido", e.target.value)}
          className="form-input smart-fill"
        />
      </Field>
      <Field label="Email" full>
        <input
          type="email"
          value={form.email ?? ""}
          onChange={(e) => update("email", e.target.value)}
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
    <div className="grid grid-cols-2 gap-3">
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
          className="form-input"
          placeholder="$0.00"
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
    <div className="grid grid-cols-2 gap-3">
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
    <div className={cn("flex flex-col gap-1.5", full && "col-span-2")}>
      <label className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground font-medium">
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
  if (min < 60) return `hace ${min} min`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `hace ${hr} h`;
  const days = Math.floor(hr / 24);
  return `hace ${days} d`;
}

// ──────────────────────────────────────────────────────────────────────────
// RetryCard — para rows en estado fitune_pending
// ──────────────────────────────────────────────────────────────────────────

function RetryCard({
  action,
  meta,
  Icon,
  onDone,
}: {
  action: PendingActionRow;
  meta: { icon: React.ComponentType<{ className?: string }>; label: string; accent: string };
  Icon: React.ComponentType<{ className?: string }>;
  onDone: (kind: "retried" | "manual") => void;
}) {
  const [isPending, startTransition] = useTransition();

  function onRetry() {
    startTransition(async () => {
      const result = await retryFitune(action.id);
      if (result.ok) {
        toast.success("FitTune procesó la acción");
        onDone("retried");
      } else {
        toast.error(result.error ?? "Reintento falló");
      }
    });
  }

  function onManual() {
    startTransition(async () => {
      const result = await markDoneManually(action.id);
      if (result.ok) {
        toast("Marcado como hecho a mano");
        onDone("manual");
      } else {
        toast.error(result.error ?? "Error");
      }
    });
  }

  return (
    <article className="bg-card border border-destructive/40 rounded-2xl p-6 relative overflow-hidden">
      <div className={cn("absolute top-0 left-0 w-[3px] h-full", meta.accent)} />

      <div className="flex items-start justify-between gap-4 mb-4">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "w-8 h-8 rounded-lg grid place-items-center",
              action.type === "cliente" && "bg-primary-soft text-primary",
              action.type === "membresia" && "bg-gold-soft text-gold",
              action.type === "reserva" && "bg-success/10 text-success"
            )}
          >
            <Icon className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-[0.14em] text-destructive font-medium leading-none">
              Pendiente en FitTune
            </div>
            <div className="text-[15px] font-semibold text-foreground mt-1">
              {meta.label}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">{relativeTime(action.created_at)}</span>
        </div>
      </div>

      <div className="bg-primary-tint border-l-2 border-primary-soft px-4 py-3 rounded-r-lg mb-4">
        <div className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground font-medium mb-1">
          Mensaje original
        </div>
        <div className="font-serif italic text-base text-foreground/80">
          &ldquo;{action.raw_message}&rdquo;
        </div>
      </div>

      <div className="flex items-start gap-3 bg-destructive/10 border border-destructive/30 rounded-lg p-3 mb-4 text-sm">
        <CircleAlert className="w-4 h-4 text-destructive mt-0.5 flex-shrink-0" />
        <div className="text-foreground/85">
          <strong>FitTune no procesó esto.</strong>
          <span className="block mt-0.5 text-foreground/70">
            La parte local (Supabase) sí quedó guardada. Solo falta sincronizar con FitTune.
          </span>
          {action.fitune_error && (
            <span className="block mt-1.5 text-xs text-muted-foreground font-mono break-all">
              {action.fitune_error}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-4 border-t border-border">
        <button
          onClick={onManual}
          disabled={isPending}
          className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition disabled:opacity-50"
          title="Si ya hiciste la acción manualmente en FitTune"
        >
          Marcar como hecho a mano
        </button>
        <button
          onClick={onRetry}
          disabled={isPending}
          className="px-4 py-2 text-sm font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-2"
        >
          <Check className="w-3.5 h-3.5" />
          {isPending ? "Reintentando..." : "Reintentar en FitTune"}
        </button>
      </div>
    </article>
  );
}
