"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { User, CreditCard, CalendarDays, AlertCircle, Check } from "lucide-react";
import { CLASSES, PACKAGES, PAYMENT_METHODS } from "@/lib/catalog";
import type { PendingActionRow } from "@/lib/types";
import { confirmAction, discardAction } from "@/app/bandeja/actions";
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

  // Estado local del form pre-llenado con los datos parseados
  const [form, setForm] = useState<Record<string, string>>(() => {
    const data = (action.parsed_data ?? {}) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(data).map(([k, v]) => [k, v == null ? "" : String(v)])
    );
  });

  function update(field: string, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  async function onConfirm() {
    startTransition(async () => {
      // Por ahora solo manejamos cliente — para membresía/reserva
      // necesitamos resolver client_id primero (próxima iteración).
      let result;
      if (action.type === "cliente") {
        result = await confirmAction(action.id, {
          type: "cliente",
          nombre: form.nombre ?? "",
          apellido: form.apellido ?? "",
          email: form.email ?? "",
        });
      } else {
        toast.info(
          `${action.type === "membresia" ? "Membresías" : "Reservas"} requieren resolver cliente — siguiente iteración.`
        );
        return;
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

  if (done) {
    return (
      <article
        className={cn(
          "bg-card border border-border rounded-2xl px-6 py-4 transition-opacity duration-300 opacity-50 flex items-center justify-between"
        )}
      >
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
      {/* Accent stripe */}
      <div className={cn("absolute top-0 left-0 w-[3px] h-full", meta.accent)} />

      {/* Header */}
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
          <ChannelBadge channel={action.channel} />
          <span className="text-muted-foreground">{relativeTime(action.created_at)}</span>
        </div>
      </div>

      {/* Quote — mensaje original */}
      <div className="bg-primary-tint border-l-2 border-primary-soft px-4 py-3 rounded-r-lg mb-5">
        <div className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground font-medium mb-1">
          Mensaje reenviado
        </div>
        <div className="font-serif italic text-base text-foreground/80">
          &ldquo;{action.raw_message}&rdquo;
        </div>
      </div>

      {/* Warnings */}
      {action.warnings && action.warnings.length > 0 && (
        <div className="flex items-start gap-3 bg-gold-soft border border-gold/30 rounded-lg p-3 mb-4 text-sm">
          <AlertCircle className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
          <div className="text-foreground/80">
            {action.warnings.join(" · ")}
          </div>
        </div>
      )}

      {/* Form por tipo */}
      {action.type === "cliente" && (
        <ClienteForm form={form} update={update} />
      )}
      {action.type === "membresia" && (
        <MembresiaForm form={form} update={update} />
      )}
      {action.type === "reserva" && (
        <ReservaForm form={form} update={update} />
      )}

      {/* Actions */}
      <div className="flex items-center justify-end gap-2 pt-4 mt-4 border-t border-border">
        <button
          onClick={onDiscard}
          disabled={isPending}
          className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition disabled:opacity-50"
        >
          Descartar
        </button>
        <button
          onClick={onConfirm}
          disabled={isPending}
          className="px-4 py-2 text-sm font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition disabled:opacity-50 inline-flex items-center gap-2"
        >
          <Check className="w-3.5 h-3.5" />
          {isPending ? "Procesando..." : "Confirmar"}
        </button>
      </div>
    </article>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Sub-forms
// ──────────────────────────────────────────────────────────────────────────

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
      <Field label="Cliente" full>
        <input
          value={form.cliente_nombre ?? ""}
          onChange={(e) => update("cliente_nombre", e.target.value)}
          className="form-input smart-fill"
        />
      </Field>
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
      <Field label="Cliente" full>
        <input
          value={form.cliente_nombre ?? ""}
          onChange={(e) => update("cliente_nombre", e.target.value)}
          className="form-input smart-fill"
        />
      </Field>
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

function ChannelBadge({ channel }: { channel: string }) {
  if (channel === "whatsapp") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full text-white bg-wa">
        WhatsApp
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full text-white bg-gradient-to-br from-[#f09433] via-[#dc2743] to-[#bc1888]">
      Instagram
    </span>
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
