"use client";

import { useState, useEffect, useTransition } from "react";
import { toast } from "sonner";
import {
  User,
  Users,
  CreditCard,
  CalendarDays,
  AlertCircle,
  Check,
  Loader2,
  CircleAlert,
  RefreshCw,
  X,
  Mail,
  DollarSign,
  Clock,
  Calendar,
  MessageSquareQuote,
  ChevronRight,
  Mic,
} from "lucide-react";
import {
  CLASSES,
  PACKAGES,
  PAYMENT_METHODS,
  PACKAGE_PRICES,
  DEFAULT_PRICE_SET,
  type Package,
  type UiPaymentMethod,
  type ClassType,
} from "@/lib/catalog";
import type { ComboStepStatus, PendingActionRow } from "@/lib/types";
import { IS_DEMO } from "@/lib/demo";
import {
  confirmAction,
  discardAction,
  resolveClientByName,
  retryFitune,
  markDoneManually,
  type ClientMatch,
  type ConfirmComboPayload,
} from "@/app/bandeja/actions";
import { cn } from "@/lib/utils";
import { SwipeableCard } from "@/components/bandeja/swipeable-card";

// En demo no se dice "enviado": el paso de FitTune no ocurre.
const SENDING_LABEL = IS_DEMO ? "Simulando en FitTune…" : "Enviando a FitTune…";
const SENT_LABEL = IS_DEMO ? "Listo (FitTune simulado)" : "Enviado a FitTune";

interface Props {
  action: PendingActionRow;
  /**
   * Cuando true, la card aplica un anillo dorado temporal — usado cuando se
   * llega a /bandeja desde una notif push para que Fátima identifique de un
   * vistazo cuál acción corresponde a la notif. El padre se encarga de
   * limpiar el flag después de ~2.5s.
   */
  highlighted?: boolean;
}

const TYPE_META = {
  cliente: {
    icon: Users,
    label: "Nuevo cliente",
    headerBg: "bg-primary-soft dark:bg-primary-soft",
    headerText: "text-primary",
    iconBg: "bg-primary/10",
    accent: "border-t-primary",
  },
  membresia: {
    icon: CreditCard,
    label: "Membresía",
    headerBg: "bg-gold-soft dark:bg-gold-soft",
    headerText: "text-gold",
    iconBg: "bg-gold/10",
    accent: "border-t-gold",
  },
  reserva: {
    icon: CalendarDays,
    label: "Reserva",
    headerBg: "bg-success/8 dark:bg-success/10",
    headerText: "text-success",
    iconBg: "bg-success/10",
    accent: "border-t-success",
  },
  combo: {
    icon: Users,
    label: "Cliente + membresía + reserva",
    headerBg: "bg-primary/10 dark:bg-primary/15",
    headerText: "text-primary",
    iconBg: "bg-primary/15",
    accent: "border-t-primary",
  },
} as const;

/**
 * Despacha por tipo. Sin hooks a propósito.
 *
 * Combo tiene un flow propio (3 sub-formularios + sub-status) y se delega a un
 * componente dedicado para no sobrecargar la card. Ese return temprano vivía
 * dentro del mismo componente que declara los hooks, asi que en un render de
 * tipo combo se saltaban los ocho: React los identifica por orden de llamada, y
 * si una card cambiara de tipo reusando la misma posición, tronaría con
 * "rendered fewer hooks than expected". Separar el despacho del componente con
 * estado lo vuelve imposible por construcción.
 */
export function ActionCard({ action, highlighted = false }: Props) {
  if (action.type === "combo") {
    return <ComboCard action={action} highlighted={highlighted} />;
  }

  return <SingleActionCard action={action} highlighted={highlighted} />;
}

function SingleActionCard({ action, highlighted = false }: Props) {
  const meta = TYPE_META[action.type as keyof typeof TYPE_META];
  const Icon = meta.icon;
  const [isPending, startTransition] = useTransition();
  const [done, setDone] = useState<"confirmed" | "discarded" | null>(null);
  // Qué operación está corriendo — usado para el overlay "Confirmando…/Descartando…"
  // que aparece sobre la card mientras la server action procesa.
  const [busy, setBusy] = useState<"confirm" | "discard" | null>(null);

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
      // Auto-seleccionamos el top-1 SIEMPRE — el server ya hace ranking
      // ponderado (exact > prefix > infix) y Fátima puede cambiarlo desde
      // el input de búsqueda inline si no es el correcto.
      if (m.length > 0) setSelectedClientId(m[0].id);
    });
  }, [action]);

  function update(f: string, v: string) { setForm((p) => ({ ...p, [f]: v })); }

  const selectedClient = matches?.find((m) => m.id === selectedClientId) ?? null;
  // Bloqueo de reserva. Dos motivos, ambos bloqueo duro (deshabilitan Confirmar):
  //  1) sinPaquete   → el cliente no tiene paquete activo.
  //  2) sinCreditos  → tiene paquete vigente pero 0 sesiones restantes.
  //     ("Ilimitado" nunca cuenta como sin créditos.)
  const sinPaquete = Boolean(
    action.type === "reserva" && selectedClient && !selectedClient.paquete_activo
  );
  const sinCreditos = Boolean(
    action.type === "reserva" &&
      selectedClient &&
      selectedClient.paquete_activo &&
      selectedClient.paquete_activo !== "Ilimitado" &&
      !(
        typeof selectedClient.sesiones_restantes === "number" &&
        selectedClient.sesiones_restantes > 0
      )
  );
  const reservaBlocked = sinPaquete || sinCreditos;

  const canConfirm = (() => {
    if (action.type === "cliente")   return Boolean(form.nombre && form.apellido && form.email);
    if (action.type === "membresia") return Boolean(selectedClientId && form.paquete && form.precio && form.metodo_pago);
    if (action.type === "reserva")   return Boolean(selectedClientId && form.clase && form.fecha && form.hora && !reservaBlocked);
    return false;
  })();

  async function onConfirm() {
    if (!canConfirm) {
      toast.error("Faltan datos para confirmar");
      return;
    }
    setBusy("confirm");
    startTransition(async () => {
      let result: { ok: boolean; error?: string } | undefined;
      if (action.type === "cliente") {
        result = await confirmAction(action.id, { type: "cliente", nombre: form.nombre ?? "", apellido: form.apellido ?? "", email: form.email ?? "" });
      } else if (action.type === "membresia" && selectedClientId) {
        result = await confirmAction(action.id, { type: "membresia", cliente_id: selectedClientId, paquete: form.paquete as Package, precio: parseFloat(form.precio || "0"), metodo_pago: form.metodo_pago as UiPaymentMethod });
      } else if (action.type === "reserva" && selectedClientId) {
        result = await confirmAction(action.id, { type: "reserva", cliente_id: selectedClientId, clase: form.clase as ClassType, fecha: form.fecha ?? "", hora: form.hora ?? "" });
      }
      if (result?.ok) { toast.success(SENT_LABEL); setDone("confirmed"); }
      else toast.error(result?.error ?? "Error desconocido");
      setBusy(null);
    });
  }

  async function onDiscard() {
    setBusy("discard");
    startTransition(async () => {
      const result = await discardAction(action.id);
      if (result.ok) { toast("Descartado"); setDone("discarded"); }
      else toast.error(result.error ?? "Error");
      setBusy(null);
    });
  }

  if (action.status === "fitune_pending" && !done) {
    return <RetryCard action={action} meta={meta} Icon={Icon} highlighted={highlighted} onDone={() => setDone("confirmed")} />;
  }

  if (done) {
    return (
      <div
        data-action-id={action.id}
        className={cn(
          "flex items-center gap-3 bg-card border border-border rounded-2xl px-4 py-3 opacity-40 transition-all duration-500",
          highlighted && "ring-2 ring-gold ring-offset-2 ring-offset-background opacity-100"
        )}
      >
        <div className={cn("w-7 h-7 rounded-xl grid place-items-center shrink-0",
          done === "confirmed" ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"
        )}>
          {done === "confirmed" ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
        </div>
        <p className="text-[13px] font-medium text-foreground/70">
          {done === "confirmed" ? "Confirmado" : "Descartado"}
          <span className="text-muted-foreground font-normal"> · {meta.label}</span>
        </p>
      </div>
    );
  }

  return (
    <SwipeableCard
      onSwipeLeft={onDiscard}
      onSwipeRight={onConfirm}
      rightDisabled={!canConfirm}
      rightDisabledLabel="Completa los datos"
      onRightDisabledAttempt={() =>
        toast.error("Faltan datos para confirmar — completa el formulario primero")
      }
      disabled={isPending || busy !== null}
    >
    <article
      data-action-id={action.id}
      className={cn(
        "relative bg-card border border-border rounded-2xl overflow-hidden",
        "border-t-[3px]", meta.accent,
        "transition-all duration-500 hover:shadow-[0_6px_28px_-8px_hsl(var(--foreground)/0.12)]",
        highlighted && "ring-2 ring-gold ring-offset-2 ring-offset-background shadow-[0_0_24px_-4px_hsl(var(--gold)/0.55)]"
      )}
    >
      {/* ── Overlay durante operación (post-swipe o tras tap a botón) ── */}
      {busy && (
        <div className="absolute inset-0 z-10 bg-background/70 backdrop-blur-md grid place-items-center rounded-2xl animate-scale-in">
          <div
            className={cn(
              "flex items-center gap-2.5 px-4 py-2.5 rounded-full shadow-lg border",
              busy === "confirm"
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-card text-foreground border-border"
            )}
          >
            <Loader2 className="w-4 h-4 animate-spin" />
            <span className="text-[13px] font-semibold tracking-tight">
              {busy === "confirm" ? SENDING_LABEL : "Descartando…"}
            </span>
          </div>
        </div>
      )}

      {/* ── Card header band ──────────────────────────── */}
      <div className={cn("flex items-center gap-2.5 px-4 py-3", meta.headerBg)}>
        <div className={cn("w-7 h-7 rounded-lg grid place-items-center shrink-0", meta.iconBg)}>
          <Icon className={cn("w-[15px] h-[15px]", meta.headerText)} />
        </div>
        <span className={cn("text-[12px] font-bold uppercase tracking-[0.1em]", meta.headerText)}>
          {meta.label}
        </span>
        <span className="ml-auto text-[11px] text-muted-foreground font-medium tabular-nums">
          {relativeTime(action.created_at)}
        </span>
      </div>

      {/* ── Body ──────────────────────────────────────── */}
      <div className="px-4 py-4 space-y-4">

        {/* Raw message (con indicador si vino de nota de voz) */}
        <div className="space-y-1.5">
          {action.is_voice_note && (
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-primary/80">
              <Mic className="w-3 h-3" />
              <span>Nota de voz · transcripción</span>
            </div>
          )}
          <div className="flex gap-2.5">
            <MessageSquareQuote className="w-4 h-4 text-muted-foreground/50 shrink-0 mt-0.5" />
            <p className="text-[13px] text-muted-foreground leading-relaxed italic">
              &ldquo;{action.raw_message}&rdquo;
            </p>
          </div>
        </div>

        {/* Warnings */}
        {action.warnings && action.warnings.length > 0 && (
          <div className="flex items-start gap-2.5 bg-gold-soft dark:bg-gold-soft border border-gold/20 rounded-xl p-3">
            <AlertCircle className="w-4 h-4 text-gold shrink-0 mt-0.5" />
            <p className="text-[12px] text-foreground/75 leading-relaxed">{action.warnings.join(" · ")}</p>
          </div>
        )}

        {/* Client resolver */}
        {action.type !== "cliente" && (
          <ClientResolver
            loading={loadingMatches}
            matches={matches}
            selectedId={selectedClientId}
            onSelect={setSelectedClientId}
            rawNameFromMessage={String((action.parsed_data as Record<string, unknown>).cliente_nombre ?? "")}
          />
        )}

        {/* Forms */}
        {action.type === "cliente"   && <ClienteForm   form={form} update={update} />}
        {action.type === "membresia" && selectedClient && <MembresiaForm form={form} update={update} />}
        {action.type === "reserva"   && selectedClient && <ReservaForm   form={form} update={update} />}

        {/* Reserva bloqueada: sin paquete o sin créditos */}
        {reservaBlocked && (
          <div className="flex items-start gap-2.5 bg-destructive/8 dark:bg-destructive/10 border border-destructive/20 rounded-xl p-3">
            <CircleAlert className="w-4 h-4 text-destructive shrink-0 mt-0.5" />
            <div className="text-[12px]">
              <strong className="text-foreground">{selectedClient?.nombre} {selectedClient?.apellido}</strong>
              {sinPaquete ? (
                <span className="text-muted-foreground"> no tiene paquete activo. Crea una membresía primero.</span>
              ) : (
                <span className="text-muted-foreground"> ya no tiene créditos en su paquete{selectedClient?.paquete_activo ? ` ${selectedClient.paquete_activo}` : ""}. Crea una membresía nueva primero.</span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── Footer ────────────────────────────────────── */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-border bg-muted/20 dark:bg-muted/10">
        {/* Package status chip */}
        {action.type === "reserva" && !reservaBlocked && selectedClient?.paquete_activo ? (
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-success/10 border border-success/20">
            <span className="w-1.5 h-1.5 rounded-full bg-success" />
            <span className="text-[11px] font-semibold text-success">
              {selectedClient.paquete_activo}
              {selectedClient.sesiones_restantes != null && ` · ${selectedClient.sesiones_restantes} ses.`}
            </span>
          </div>
        ) : <div />}

        <div className="flex items-center gap-2">
          <button
            onClick={onDiscard}
            disabled={isPending}
            className="h-8 px-3 text-[12px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-xl transition-all duration-150 disabled:opacity-40"
          >
            Descartar
          </button>
          <button
            onClick={onConfirm}
            disabled={isPending || !canConfirm}
            className="h-8 px-4 text-[13px] font-semibold bg-primary text-primary-foreground rounded-xl hover:bg-primary/90 transition-all duration-150 disabled:opacity-35 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
          >
            {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            {isPending ? "Procesando…" : "Confirmar"}
          </button>
        </div>
      </div>
    </article>
    </SwipeableCard>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Client resolver
// ──────────────────────────────────────────────────────────────────────────

function ClientResolver({
  loading, matches, selectedId, onSelect, rawNameFromMessage,
}: {
  loading: boolean;
  matches: ClientMatch[] | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  rawNameFromMessage: string;
}) {
  // Estado del input "Buscar otro cliente". Cuando vacío → ocultamos el dropdown.
  // Cuando >=1 char → mostramos lista filtrada en cliente sobre los matches ya
  // cargados (no re-llamamos al server para no flickear).
  const [query, setQuery] = useState("");

  if (loading) {
    return (
      <div className="flex items-center gap-2.5 bg-muted/40 rounded-xl px-3.5 py-3 text-[12px] text-muted-foreground">
        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
        Buscando cliente…
      </div>
    );
  }

  if (!matches || matches.length === 0) {
    return (
      <div className="flex items-start gap-2.5 bg-destructive/8 dark:bg-destructive/10 border border-destructive/20 rounded-xl p-3">
        <CircleAlert className="w-4 h-4 text-destructive shrink-0 mt-0.5" />
        <div className="text-[12px]">
          <strong className="text-foreground">No se encontró &ldquo;{rawNameFromMessage}&rdquo;</strong>
          <span className="text-muted-foreground block mt-0.5">Crea el cliente primero y vuelve a intentar.</span>
        </div>
      </div>
    );
  }

  if (matches.length === 1) {
    const c = matches[0];
    return (
      <div className="flex items-center gap-3 bg-success/8 dark:bg-success/10 border border-success/20 rounded-xl px-3 py-2.5">
        <div className="w-7 h-7 rounded-full bg-success/15 text-success grid place-items-center shrink-0">
          <Check className="w-3.5 h-3.5" />
        </div>
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-foreground truncate">{c.nombre} {c.apellido}</p>
          <p className="text-[11px] text-muted-foreground truncate">{c.email}</p>
        </div>
      </div>
    );
  }

  // Multi-match: top-1 visible + búsqueda inline.
  const selected = matches.find((m) => m.id === selectedId) ?? matches[0];

  // Filtrado en cliente cuando el user tipea — busca infijo case-insensitive
  // en nombre, apellido o email. Cap a 8 sugerencias.
  const q = query.trim().toLowerCase();
  const filtered = q
    ? matches.filter((c) => {
        const blob = `${c.nombre} ${c.apellido} ${c.email}`.toLowerCase();
        return blob.includes(q);
      }).slice(0, 8)
    : [];

  return (
    <div className="bg-gold-soft dark:bg-gold-soft border border-gold/20 rounded-xl p-3">
      {/* Encabezado: candidato seleccionado + hint */}
      <div className="flex items-start gap-3 mb-2.5">
        <div className="w-7 h-7 rounded-full bg-gold/15 text-gold grid place-items-center shrink-0 mt-0.5">
          <Check className="w-3.5 h-3.5" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-[13px] font-semibold text-foreground truncate">
            {selected.nombre} {selected.apellido}
          </p>
          <p className="text-[11px] text-muted-foreground truncate">
            {selected.email}
            {selected.paquete_activo
              ? ` · ${selected.paquete_activo}${selected.sesiones_restantes != null ? ` (${selected.sesiones_restantes})` : ""}`
              : " · Sin paquete"}
          </p>
          <p className="text-[10px] text-muted-foreground/80 mt-1">
            {matches.length} coincidencias con &ldquo;{rawNameFromMessage}&rdquo; — buscá si no es éste
          </p>
        </div>
      </div>

      {/* Input de búsqueda + lista filtrada inline */}
      <div className="relative">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por apellido o email…"
          className="form-input w-full text-[12px] pl-8"
          autoComplete="off"
        />
        <User className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground/60 pointer-events-none" />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 grid place-items-center text-muted-foreground hover:text-foreground rounded-full hover:bg-muted/60 transition-all duration-150"
            aria-label="Limpiar búsqueda"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {q && (
        <div className="flex flex-col gap-1.5 mt-2 max-h-[280px] overflow-y-auto">
          {filtered.length === 0 ? (
            <p className="text-[12px] text-muted-foreground px-2 py-2">
              Sin coincidencias con &ldquo;{query}&rdquo;
            </p>
          ) : (
            filtered.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => { onSelect(c.id); setQuery(""); }}
                className={cn(
                  "flex items-center gap-2.5 p-2.5 bg-card border rounded-xl text-left transition-all duration-150",
                  selectedId === c.id
                    ? "border-primary ring-1 ring-primary/20"
                    : "border-border hover:border-primary/40"
                )}
              >
                <div className="flex-1 min-w-0">
                  <p className="text-[13px] font-semibold text-foreground truncate">{c.nombre} {c.apellido}</p>
                  <p className="text-[11px] text-muted-foreground truncate">
                    {c.email} · {c.paquete_activo ? `${c.paquete_activo}${c.sesiones_restantes != null ? ` (${c.sesiones_restantes})` : ""}` : "Sin paquete"}
                  </p>
                </div>
                <ChevronRight className={cn("w-4 h-4 shrink-0 transition-opacity", selectedId === c.id ? "text-primary opacity-100" : "opacity-0")} />
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Forms
// ──────────────────────────────────────────────────────────────────────────

function ClienteForm({ form, update }: { form: Record<string, string>; update: (k: string, v: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <Field label="Nombre" icon={User}>
        <input value={form.nombre ?? ""} onChange={(e) => update("nombre", e.target.value)} placeholder="Ana" className="form-input pl-8" />
      </Field>
      <Field label="Apellido" icon={User}>
        <input value={form.apellido ?? ""} onChange={(e) => update("apellido", e.target.value)} placeholder="García" className="form-input pl-8" />
      </Field>
      <Field label="Email" icon={Mail} full>
        <input type="email" value={form.email ?? ""} onChange={(e) => update("email", e.target.value)} placeholder="ana@ejemplo.com" className="form-input pl-8" />
      </Field>
    </div>
  );
}

function MembresiaForm({ form, update }: { form: Record<string, string>; update: (k: string, v: string) => void }) {
  /**
   * Cuando Fátima cambia el paquete del select, autopoblar el precio:
   *  - Si el input de precio está vacío → poner default del paquete nuevo.
   *  - Si el valor actual coincide con CUALQUIER precio default conocido
   *    (incluido el del paquete anterior), también lo reemplazamos —
   *    asumimos que era el default heredado, no un override custom.
   *  - Si el valor actual NO está en el set de defaults, respetamos (Fátima
   *    ya editó manualmente, p.ej. cliente con descuento).
   */
  function handlePaqueteChange(newPaquete: string) {
    update("paquete", newPaquete);

    const defaultPrice = PACKAGE_PRICES[newPaquete as Package];
    if (defaultPrice == null) return; // paquete fuera de catálogo, no tocar precio

    const currentPrecio = (form.precio ?? "").trim();
    if (currentPrecio === "") {
      update("precio", String(defaultPrice));
      return;
    }
    const currentNum = parseFloat(currentPrecio);
    if (!Number.isFinite(currentNum)) {
      update("precio", String(defaultPrice));
      return;
    }
    if (DEFAULT_PRICE_SET.has(currentNum)) {
      update("precio", String(defaultPrice));
    }
    // else: precio custom — no lo tocamos
  }

  return (
    <div className="grid grid-cols-2 gap-2.5">
      <Field label="Paquete" icon={CreditCard}>
        <select value={form.paquete ?? ""} onChange={(e) => handlePaqueteChange(e.target.value)} className="form-input pl-8">
          <option value="">— elige —</option>
          {PACKAGES.map((p) => <option key={p}>{p}</option>)}
        </select>
      </Field>
      <Field label="Precio MXN" icon={DollarSign}>
        <input type="number" value={form.precio ?? ""} onChange={(e) => update("precio", e.target.value)} placeholder="0" className="form-input pl-8" />
      </Field>
      <Field label="Método de pago" icon={CreditCard} full>
        <select value={form.metodo_pago ?? ""} onChange={(e) => update("metodo_pago", e.target.value)} className="form-input pl-8">
          <option value="">— elige —</option>
          {PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}
        </select>
      </Field>
    </div>
  );
}

function ReservaForm({ form, update }: { form: Record<string, string>; update: (k: string, v: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <Field label="Clase" icon={CalendarDays} full>
        <select value={form.clase ?? ""} onChange={(e) => update("clase", e.target.value)} className="form-input pl-8">
          <option value="">— elige —</option>
          {CLASSES.map((c) => <option key={c}>{c}</option>)}
        </select>
      </Field>
      <Field label="Fecha" icon={Calendar}>
        <input type="date" value={form.fecha ?? ""} onChange={(e) => update("fecha", e.target.value)} className="form-input pl-8" />
      </Field>
      <Field label="Hora" icon={Clock}>
        <input type="time" value={form.hora ?? ""} onChange={(e) => update("hora", e.target.value)} className="form-input pl-8" />
      </Field>
    </div>
  );
}

function Field({
  label, icon: FieldIcon, full, children,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  full?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex flex-col gap-1", full && "col-span-2")}>
      <label className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">{label}</label>
      <div className="relative">
        <FieldIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground/60 pointer-events-none" />
        {children}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Relative time
// ──────────────────────────────────────────────────────────────────────────

function relativeTime(iso: string): string {
  const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return "ahora";
  if (min < 60) return `${min} min`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} h`;
  return `${Math.floor(hr / 24)} d`;
}

// ──────────────────────────────────────────────────────────────────────────
// Retry card (fitune_pending)
// ──────────────────────────────────────────────────────────────────────────

function RetryCard({
  action, meta, Icon, onDone, highlighted = false,
}: {
  action: PendingActionRow;
  meta: typeof TYPE_META[keyof typeof TYPE_META];
  Icon: React.ComponentType<{ className?: string }>;
  onDone: () => void;
  highlighted?: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const [busy, setBusy] = useState<"retry" | "manual" | null>(null);

  function onRetry() {
    setBusy("retry");
    startTransition(async () => {
      const r = await retryFitune(action.id);
      if (r.ok) { toast.success(IS_DEMO ? SENT_LABEL : "FitTune procesó la acción"); onDone(); }
      else toast.error(r.error ?? "Reintento falló");
      setBusy(null);
    });
  }
  function onManual() {
    setBusy("manual");
    startTransition(async () => {
      const r = await markDoneManually(action.id);
      if (r.ok) { toast("Marcado como hecho manualmente"); onDone(); }
      else toast.error(r.error ?? "Error");
      setBusy(null);
    });
  }

  return (
    <SwipeableCard
      onSwipeRight={onRetry}
      onSwipeLeft={onManual}
      rightLabel="Reintentar"
      leftLabel="Hecho a mano"
      rightTone="primary"
      leftTone="muted"
      disabled={isPending || busy !== null}
    >
    <article
      data-action-id={action.id}
      className={cn(
        "relative bg-card border border-destructive/30 border-t-[3px] border-t-destructive rounded-2xl overflow-hidden transition-all duration-500",
        highlighted && "ring-2 ring-gold ring-offset-2 ring-offset-background shadow-[0_0_24px_-4px_hsl(var(--gold)/0.55)]"
      )}
    >
      {/* ── Overlay durante operación ── */}
      {busy && (
        <div className="absolute inset-0 z-10 bg-background/70 backdrop-blur-md grid place-items-center rounded-2xl animate-scale-in">
          <div
            className={cn(
              "flex items-center gap-2.5 px-4 py-2.5 rounded-full shadow-lg border",
              busy === "retry"
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-card text-foreground border-border"
            )}
          >
            <Loader2 className="w-4 h-4 animate-spin" />
            <span className="text-[13px] font-semibold tracking-tight">
              {busy === "retry" ? (IS_DEMO ? SENDING_LABEL : "Reintentando en FitTune…") : "Marcando como hecho…"}
            </span>
          </div>
        </div>
      )}
      {/* Header */}
      <div className="flex items-center gap-2.5 px-4 py-3 bg-destructive/6 dark:bg-destructive/10">
        <div className="w-7 h-7 rounded-lg bg-destructive/10 grid place-items-center shrink-0">
          <Icon className="w-[15px] h-[15px] text-destructive" />
        </div>
        <span className="text-[12px] font-bold uppercase tracking-[0.1em] text-destructive">
          Pendiente en FitTune
        </span>
        <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">{relativeTime(action.created_at)}</span>
      </div>

      {/* Body */}
      <div className="px-4 py-4 space-y-3">
        <div className="space-y-1.5">
          {action.is_voice_note && (
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-primary/80">
              <Mic className="w-3 h-3" />
              <span>Nota de voz · transcripción</span>
            </div>
          )}
          <div className="flex gap-2.5">
            <MessageSquareQuote className="w-4 h-4 text-muted-foreground/50 shrink-0 mt-0.5" />
            <p className="text-[13px] text-muted-foreground leading-relaxed italic">&ldquo;{action.raw_message}&rdquo;</p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 bg-destructive/8 dark:bg-destructive/10 border border-destructive/20 rounded-xl p-3">
          <CircleAlert className="w-4 h-4 text-destructive shrink-0 mt-0.5" />
          <div className="text-[12px]">
            <strong className="text-foreground">FitTune no procesó esto.</strong>
            <span className="text-muted-foreground block mt-0.5">Supabase sí quedó guardado — solo falta sincronizar con FitTune.</span>
            {action.fitune_error && (
              <code className="block mt-2 text-[10px] text-muted-foreground bg-muted/50 rounded-lg px-2 py-1.5 break-all font-mono">
                {action.fitune_error}
              </code>
            )}
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border bg-muted/20 dark:bg-muted/10">
        <button
          onClick={onManual}
          disabled={isPending}
          className="h-8 px-3 text-[12px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-xl transition-all duration-150 disabled:opacity-40"
        >
          Hecho a mano
        </button>
        <button
          onClick={onRetry}
          disabled={isPending}
          className="h-8 px-4 text-[13px] font-semibold bg-primary text-primary-foreground rounded-xl hover:bg-primary/90 transition-all duration-150 disabled:opacity-35 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
        >
          {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          {isPending ? "Reintentando…" : "Reintentar"}
        </button>
      </div>
    </article>
    </SwipeableCard>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// COMBO CARD — cliente + membresía + reserva en una sola pasada
// ════════════════════════════════════════════════════════════════════════════

interface ComboCardProps {
  action: PendingActionRow;
  highlighted?: boolean;
}

type ComboKind =
  | "cliente+membresia"
  | "membresia+reserva"
  | "cliente+membresia+reserva";

/**
 * Estructura esperada de action.parsed_data cuando type='combo'.
 * Defensiva: cada sub-objeto puede ser parcial si Gemini no extrajo todo.
 */
interface ComboParsedData {
  kind?: ComboKind;
  cliente?: { nombre?: string | null; apellido?: string | null; email?: string | null } | null;
  cliente_nombre?: string | null;
  membresia?: {
    paquete?: string | null;
    paquete_raw?: string | null;
    precio?: number | string | null;
    metodo_pago?: string | null;
  };
  reserva?: {
    clase?: string | null;
    clase_raw?: string | null;
    fecha?: string | null;
    hora?: string | null;
  } | null;
}

/** Label legible del kind para mostrar en headers de la card combo. */
function comboLabel(k: ComboKind): string {
  if (k === "cliente+membresia") return "Cliente + membresía";
  if (k === "membresia+reserva") return "Membresía + reserva";
  return "Cliente + membresía + reserva";
}

function ComboCard({ action, highlighted = false }: ComboCardProps) {
  const meta = TYPE_META.combo;
  const Icon = meta.icon;
  const [isPending, startTransition] = useTransition();
  const [done, setDone] = useState<"confirmed" | "discarded" | null>(null);
  const [busy, setBusy] = useState<"confirm" | "discard" | "retry" | null>(null);

  // Fuentes de hidratación: prioridad confirm_payload (Fátima ya validó) y
  // fallback a parsed_data (lo que Gemini extrajo). Ver razonamiento extenso
  // en la sesión 2026-05-27 noche.
  const parsed = (action.parsed_data ?? {}) as ComboParsedData;
  const confirmed = (action.confirm_payload ?? null) as ConfirmComboPayload | null;
  const isCombo = confirmed?.type === "combo";

  // Inferir kind: confirm_payload manda, sino parsed, sino default seguro.
  const kind: ComboKind =
    (isCombo ? confirmed.kind : parsed.kind) ?? "cliente+membresia+reserva";
  const hasCliente = kind !== "membresia+reserva";
  const hasReserva = kind !== "cliente+membresia";

  // Helpers para leer de confirm o parsed con narrowing por kind.
  const cClienteSrc = isCombo && confirmed.kind !== "membresia+reserva"
    ? confirmed.cliente
    : null;
  const cMembresiaSrc = isCombo ? confirmed.membresia : null;
  const cReservaSrc = isCombo && confirmed.kind !== "cliente+membresia"
    ? confirmed.reserva
    : null;

  const [cliente, setCliente] = useState({
    nombre: (cClienteSrc?.nombre ?? parsed.cliente?.nombre) ?? "",
    apellido: (cClienteSrc?.apellido ?? parsed.cliente?.apellido) ?? "",
    email: (cClienteSrc?.email ?? parsed.cliente?.email) ?? "",
  });

  // Para kind="membresia+reserva", el cliente es referencial — mostramos
  // un resolver (auto-selecciona top-1, igual que MembresiaForm standalone).
  const initialClienteNombre = isCombo && confirmed.kind === "membresia+reserva"
    ? "" // el id ya fue resuelto; usamos selectedClientId
    : (parsed.cliente_nombre ?? "").trim();
  const initialClienteId = isCombo && confirmed.kind === "membresia+reserva"
    ? confirmed.cliente_id
    : null;
  const [selectedClientId, setSelectedClientId] = useState<string | null>(initialClienteId);
  const [matches, setMatches] = useState<ClientMatch[] | null>(null);
  const [loadingMatches, setLoadingMatches] = useState(false);

  // Resolver de cliente para membresia+reserva: igual que las acciones
  // standalone, busca por nombre y auto-selecciona top-1.
  useEffect(() => {
    if (kind !== "membresia+reserva") return;
    // Si ya tenemos id (porque vino del confirm_payload), no buscar.
    if (initialClienteId) return;
    if (!initialClienteNombre) { setMatches([]); return; }
    setLoadingMatches(true);
    resolveClientByName(initialClienteNombre).then((m) => {
      setMatches(m);
      setLoadingMatches(false);
      if (m.length > 0) setSelectedClientId(m[0].id);
    });
  }, [kind, initialClienteNombre, initialClienteId]);

  const [membresia, setMembresia] = useState({
    paquete: (cMembresiaSrc?.paquete ?? parsed.membresia?.paquete ?? "") as string,
    precio: cMembresiaSrc
      ? String(cMembresiaSrc.precio ?? "")
      : parsed.membresia?.precio != null
        ? String(parsed.membresia.precio)
        : "",
    metodo_pago: (cMembresiaSrc?.metodo_pago ?? parsed.membresia?.metodo_pago ?? "") as string,
  });
  const [reserva, setReserva] = useState({
    clase: (cReservaSrc?.clase ?? parsed.reserva?.clase ?? "") as string,
    fecha: (cReservaSrc?.fecha ?? parsed.reserva?.fecha) ?? "",
    hora: (cReservaSrc?.hora ?? parsed.reserva?.hora) ?? "",
  });

  // Auto-poblar precio cuando cambia el paquete (mismo patrón que MembresiaForm)
  function handlePaqueteChange(newPaquete: string) {
    setMembresia((p) => {
      const next = { ...p, paquete: newPaquete };
      const defaultPrice = PACKAGE_PRICES[newPaquete as Package];
      if (defaultPrice == null) return next;
      const currentNum = parseFloat((p.precio ?? "").trim());
      if (!p.precio.trim() || !Number.isFinite(currentNum) || DEFAULT_PRICE_SET.has(currentNum)) {
        next.precio = String(defaultPrice);
      }
      return next;
    });
  }

  const progress = action.combo_progress ?? null;
  const isFitunePending = action.status === "fitune_pending";

  // Validez por sección — separamos para poder pedir solo lo que toca según
  // el flujo (confirm inicial vs retry parcial) y según el kind (qué bloques
  // están en pantalla).
  const clienteOk = hasCliente
    ? Boolean(cliente.nombre.trim() && cliente.apellido.trim() && cliente.email.trim())
    : Boolean(selectedClientId);
  const membresiaOk = Boolean(membresia.paquete && membresia.precio && membresia.metodo_pago);
  const reservaOk = hasReserva
    ? Boolean(reserva.clase && reserva.fecha && reserva.hora)
    : true;

  // Confirm inicial: los bloques aplicables al kind deben estar completos.
  const canConfirm = clienteOk && membresiaOk && reservaOk;

  // Retry: solo exigimos campos de pasos NO done. Los done ya están en
  // FitTune; el state local puede estar vacío si parsed_data no traía esos
  // datos. Slots null (paso no aplicable) cuentan como "OK".
  const canRetry =
    (!hasCliente || progress?.cliente?.status === "done" || clienteOk) &&
    (progress?.membresia?.status === "done" || membresiaOk) &&
    (!hasReserva || progress?.reserva?.status === "done" || reservaOk);

  /**
   * Arma el payload del confirm/retry. Discrimina por kind para que el server
   * reciba el shape correcto (sin campos extra del kind viejo). Devuelve null
   * si el state actual no es suficiente para construir el payload.
   */
  function buildComboPayload(): ConfirmComboPayload | null {
    if (kind === "cliente+membresia+reserva") {
      if (!clienteOk || !membresiaOk || !reservaOk) return null;
      return {
        type: "combo",
        kind,
        cliente: {
          nombre: cliente.nombre.trim(),
          apellido: cliente.apellido.trim(),
          email: cliente.email.trim(),
        },
        membresia: {
          paquete: membresia.paquete as Package,
          precio: parseFloat(membresia.precio || "0"),
          metodo_pago: membresia.metodo_pago as UiPaymentMethod,
        },
        reserva: {
          clase: reserva.clase as ClassType,
          fecha: reserva.fecha,
          hora: reserva.hora,
        },
      };
    }
    if (kind === "cliente+membresia") {
      if (!clienteOk || !membresiaOk) return null;
      return {
        type: "combo",
        kind,
        cliente: {
          nombre: cliente.nombre.trim(),
          apellido: cliente.apellido.trim(),
          email: cliente.email.trim(),
        },
        membresia: {
          paquete: membresia.paquete as Package,
          precio: parseFloat(membresia.precio || "0"),
          metodo_pago: membresia.metodo_pago as UiPaymentMethod,
        },
      };
    }
    // kind === "membresia+reserva"
    if (!selectedClientId || !membresiaOk || !reservaOk) return null;
    return {
      type: "combo",
      kind,
      cliente_id: selectedClientId,
      membresia: {
        paquete: membresia.paquete as Package,
        precio: parseFloat(membresia.precio || "0"),
        metodo_pago: membresia.metodo_pago as UiPaymentMethod,
      },
      reserva: {
        clase: reserva.clase as ClassType,
        fecha: reserva.fecha,
        hora: reserva.hora,
      },
    };
  }

  async function onConfirm() {
    const payload = buildComboPayload();
    if (!payload) {
      toast.error("Faltan datos para confirmar");
      return;
    }
    setBusy("confirm");
    startTransition(async () => {
      const result = await confirmAction(action.id, payload);
      if (result?.ok) { toast.success(SENT_LABEL); setDone("confirmed"); }
      else toast.error(result?.error ?? "Error desconocido");
      setBusy(null);
    });
  }

  async function onDiscard() {
    setBusy("discard");
    startTransition(async () => {
      const r = await discardAction(action.id);
      if (r.ok) { toast("Descartado"); setDone("discarded"); }
      else toast.error(r.error ?? "Error");
      setBusy(null);
    });
  }

  async function onRetry() {
    // El retry manda el state ACTUAL del card como override. Si Fátima editó
    // algún campo después del fallo (típico: arreglar clase u hora), el retry
    // usa esos valores. Validamos con canRetry — los pasos done no se
    // re-ejecutan, no necesitan su sección llena en el state local.
    if (!canRetry) {
      toast.error("Faltan datos para reintentar");
      return;
    }
    const payload = buildComboPayload();
    if (!payload) {
      toast.error("Faltan datos para reintentar");
      return;
    }
    setBusy("retry");
    startTransition(async () => {
      const r = await retryFitune(action.id, payload);
      if (r.ok) { toast.success("Acción completada"); setDone("confirmed"); }
      else toast.error(r.error ?? "Retry falló");
      setBusy(null);
    });
  }

  if (done) {
    return (
      <div
        data-action-id={action.id}
        className={cn(
          "flex items-center gap-3 bg-card border border-border rounded-2xl px-4 py-3 opacity-40 transition-all duration-500",
          highlighted && "ring-2 ring-gold ring-offset-2 ring-offset-background opacity-100"
        )}
      >
        <div className={cn("w-7 h-7 rounded-xl grid place-items-center shrink-0",
          done === "confirmed" ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"
        )}>
          {done === "confirmed" ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
        </div>
        <p className="text-[13px] font-medium text-foreground/70">
          {done === "confirmed" ? "Confirmado" : "Descartado"}
        </p>
      </div>
    );
  }

  return (
    <SwipeableCard
      onSwipeLeft={onDiscard}
      onSwipeRight={isFitunePending ? onRetry : onConfirm}
      rightDisabled={isFitunePending ? !canRetry : !canConfirm}
      rightDisabledLabel="Completa los datos"
      onRightDisabledAttempt={() =>
        toast.error(
          isFitunePending
            ? "Completa los datos de los pasos pendientes"
            : "Faltan datos para confirmar — completa los 3 bloques"
        )
      }
      disabled={isPending || busy !== null}
    >
      <article
        data-action-id={action.id}
        className={cn(
          "relative bg-card border border-border rounded-2xl overflow-hidden",
          "border-t-[3px]", meta.accent,
          "transition-all duration-500 hover:shadow-[0_6px_28px_-8px_hsl(var(--foreground)/0.12)]",
          highlighted && "ring-2 ring-gold ring-offset-2 ring-offset-background shadow-[0_0_24px_-4px_hsl(var(--gold)/0.55)]"
        )}
      >
        {busy && (
          <div className="absolute inset-0 z-10 bg-background/70 backdrop-blur-md grid place-items-center rounded-2xl animate-scale-in">
            <div className={cn(
              "flex items-center gap-2.5 px-4 py-2.5 rounded-full shadow-lg border",
              busy === "discard"
                ? "bg-card text-foreground border-border"
                : "bg-primary text-primary-foreground border-primary"
            )}>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span className="text-[13px] font-semibold tracking-tight">
                {busy === "discard" ? "Descartando…" : busy === "retry" ? "Reintentando…" : SENDING_LABEL}
              </span>
            </div>
          </div>
        )}

        {/* Header */}
        <div className={cn("flex items-center gap-2.5 px-4 py-3", meta.headerBg)}>
          <div className={cn("w-7 h-7 rounded-lg grid place-items-center shrink-0", meta.iconBg)}>
            <Icon className={cn("w-[15px] h-[15px]", meta.headerText)} />
          </div>
          <span className={cn("text-[11px] font-bold uppercase tracking-[0.1em]", meta.headerText)}>
            {comboLabel(kind)}{isFitunePending ? " · pendiente FitTune" : ""}
          </span>
          <span className="ml-auto text-[11px] text-muted-foreground font-medium tabular-nums">
            {relativeTime(action.created_at)}
          </span>
        </div>

        {/* Body */}
        <div className="px-4 py-4 space-y-4">
          {/* Raw message (con indicador si vino de nota de voz) */}
          <div className="space-y-1.5">
            {action.is_voice_note && (
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-primary/80">
                <Mic className="w-3 h-3" />
                <span>Nota de voz · transcripción</span>
              </div>
            )}
            <div className="flex gap-2.5">
              <MessageSquareQuote className="w-4 h-4 text-muted-foreground/50 shrink-0 mt-0.5" />
              <p className="text-[13px] text-muted-foreground leading-relaxed italic">
                &ldquo;{action.raw_message}&rdquo;
              </p>
            </div>
          </div>

          {/* Warnings */}
          {action.warnings && action.warnings.length > 0 && (
            <div className="flex items-start gap-2.5 bg-gold-soft dark:bg-gold-soft border border-gold/20 rounded-xl p-3">
              <AlertCircle className="w-4 h-4 text-gold shrink-0 mt-0.5" />
              <p className="text-[12px] text-foreground/75 leading-relaxed">{action.warnings.join(" · ")}</p>
            </div>
          )}

          {(() => {
            // Render dinámico de secciones según kind. Numeración va contando
            // las secciones realmente mostradas (1..n) — si no hay cliente,
            // membresía es la 1, no la 2.
            const sections: React.ReactNode[] = [];
            let idx = 0;

            if (hasCliente) {
              idx += 1;
              sections.push(
                <ComboSection
                  key="cliente"
                  label={`${idx}. Cliente nuevo`}
                  icon={Users}
                  status={progress?.cliente?.status ?? null}
                  error={progress?.cliente?.error ?? null}
                  disabled={progress?.cliente?.status === "done"}
                >
                  <div className="grid grid-cols-2 gap-2.5">
                    <Field label="Nombre" icon={User}>
                      <input value={cliente.nombre} onChange={(e) => setCliente((p) => ({ ...p, nombre: e.target.value }))} placeholder="Ana" className="form-input pl-8" />
                    </Field>
                    <Field label="Apellido" icon={User}>
                      <input value={cliente.apellido} onChange={(e) => setCliente((p) => ({ ...p, apellido: e.target.value }))} placeholder="García" className="form-input pl-8" />
                    </Field>
                    <Field label="Email" icon={Mail} full>
                      <input type="email" value={cliente.email} onChange={(e) => setCliente((p) => ({ ...p, email: e.target.value }))} placeholder="ana@ejemplo.com" className="form-input pl-8" />
                    </Field>
                  </div>
                </ComboSection>
              );
            } else {
              // membresia+reserva: cliente existente, reusamos el ClientResolver
              // standalone (top-1 auto-selected + input de búsqueda inline para
              // cambiar de Mariana A a Mariana B si hay varios matches).
              idx += 1;
              sections.push(
                <ComboSection
                  key="cliente-existente"
                  label={`${idx}. Cliente`}
                  icon={Users}
                  status={null}
                  error={null}
                  disabled={false}
                >
                  <ClientResolver
                    loading={loadingMatches}
                    matches={matches}
                    selectedId={selectedClientId}
                    onSelect={setSelectedClientId}
                    rawNameFromMessage={initialClienteNombre || "cliente"}
                  />
                </ComboSection>
              );
            }

            idx += 1;
            sections.push(
              <ComboSection
                key="membresia"
                label={`${idx}. Membresía`}
                icon={CreditCard}
                status={progress?.membresia?.status ?? null}
                error={progress?.membresia?.error ?? null}
                disabled={progress?.membresia?.status === "done"}
              >
                <div className="grid grid-cols-2 gap-2.5">
                  <Field label="Paquete" icon={CreditCard}>
                    <select value={membresia.paquete} onChange={(e) => handlePaqueteChange(e.target.value)} className="form-input pl-8">
                      <option value="">— elige —</option>
                      {PACKAGES.map((p) => <option key={p}>{p}</option>)}
                    </select>
                  </Field>
                  <Field label="Precio MXN" icon={DollarSign}>
                    <input type="number" value={membresia.precio} onChange={(e) => setMembresia((p) => ({ ...p, precio: e.target.value }))} placeholder="0" className="form-input pl-8" />
                  </Field>
                  <Field label="Método de pago" icon={CreditCard} full>
                    <select value={membresia.metodo_pago} onChange={(e) => setMembresia((p) => ({ ...p, metodo_pago: e.target.value }))} className="form-input pl-8">
                      <option value="">— elige —</option>
                      {PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}
                    </select>
                  </Field>
                </div>
              </ComboSection>
            );

            if (hasReserva) {
              idx += 1;
              sections.push(
                <ComboSection
                  key="reserva"
                  label={`${idx}. Reserva`}
                  icon={CalendarDays}
                  status={progress?.reserva?.status ?? null}
                  error={progress?.reserva?.error ?? null}
                  disabled={progress?.reserva?.status === "done"}
                >
                  <div className="grid grid-cols-2 gap-2.5">
                    <Field label="Clase" icon={CalendarDays} full>
                      <select value={reserva.clase} onChange={(e) => setReserva((p) => ({ ...p, clase: e.target.value }))} className="form-input pl-8">
                        <option value="">— elige —</option>
                        {CLASSES.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </Field>
                    <Field label="Fecha" icon={Calendar}>
                      <input type="date" value={reserva.fecha} onChange={(e) => setReserva((p) => ({ ...p, fecha: e.target.value }))} className="form-input pl-8" />
                    </Field>
                    <Field label="Hora" icon={Clock}>
                      <input type="time" value={reserva.hora} onChange={(e) => setReserva((p) => ({ ...p, hora: e.target.value }))} className="form-input pl-8" />
                    </Field>
                  </div>
                </ComboSection>
              );
            }

            return sections;
          })()}

          {/* Error de fitune (solo en fitune_pending) */}
          {isFitunePending && action.fitune_error && (
            <div className="flex items-start gap-2.5 bg-destructive/8 dark:bg-destructive/10 border border-destructive/20 rounded-xl p-3">
              <CircleAlert className="w-4 h-4 text-destructive shrink-0 mt-0.5" />
              <code className="text-[10px] text-muted-foreground bg-muted/50 rounded-lg px-2 py-1.5 break-all font-mono flex-1">
                {action.fitune_error}
              </code>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border bg-muted/20 dark:bg-muted/10">
          {!isFitunePending && (
            <button
              onClick={onDiscard}
              disabled={isPending}
              className="h-8 px-3 text-[12px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-xl transition-all duration-150 disabled:opacity-40"
            >
              Descartar
            </button>
          )}
          {isFitunePending ? (
            <button
              onClick={onRetry}
              disabled={isPending || !canRetry}
              className="h-8 px-4 text-[13px] font-semibold bg-primary text-primary-foreground rounded-xl hover:bg-primary/90 transition-all duration-150 disabled:opacity-35 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
            >
              {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              {isPending ? "Reintentando…" : "Reintentar pasos fallados"}
            </button>
          ) : (
            <button
              onClick={onConfirm}
              disabled={isPending || !canConfirm}
              className="h-8 px-4 text-[13px] font-semibold bg-primary text-primary-foreground rounded-xl hover:bg-primary/90 transition-all duration-150 disabled:opacity-35 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
            >
              {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              {isPending ? "Procesando…" : "Confirmar todo"}
            </button>
          )}
        </div>
      </article>
    </SwipeableCard>
  );
}

/**
 * Bloque de sección para un sub-paso del combo. Muestra un encabezado con el
 * label + icono + sub-status (pending/done/failed cuando hay combo_progress).
 * Cuando el sub-paso está 'done', el contenido se atenúa visualmente — Fátima
 * no debe editar pasos ya completados (no se re-ejecutan en retry).
 */
function ComboSection({
  label, icon: SectionIcon, status, error, disabled = false, children,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  status: ComboStepStatus | null;
  error?: string | null;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const statusTone = (() => {
    if (status === "done") return { dot: "bg-success", text: "text-success", label: "Hecho" };
    if (status === "failed") return { dot: "bg-destructive", text: "text-destructive", label: "Falló" };
    if (status === "pending") return { dot: "bg-muted-foreground/40", text: "text-muted-foreground", label: "Pendiente" };
    return null;
  })();

  return (
    <div className={cn("rounded-2xl border border-border bg-muted/15 dark:bg-muted/10 p-3", disabled && "opacity-60")}>
      <div className="flex items-center gap-2 mb-2.5">
        <SectionIcon className="w-3.5 h-3.5 text-muted-foreground" />
        <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">{label}</span>
        {statusTone && (
          <span className={cn("ml-auto inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide", statusTone.text)}>
            <span className={cn("w-1.5 h-1.5 rounded-full", statusTone.dot)} />
            {statusTone.label}
          </span>
        )}
      </div>
      <div className={cn(disabled && "pointer-events-none")}>{children}</div>
      {status === "failed" && error && (
        <code className="block mt-2 text-[10px] text-muted-foreground bg-muted/50 rounded-lg px-2 py-1.5 break-all font-mono">
          {error}
        </code>
      )}
    </div>
  );
}
