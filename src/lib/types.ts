import type {
  ActionType,
  Channel,
  ClassType,
  Package,
  UiPaymentMethod,
} from "./catalog";

/**
 * Resultado del parser de IA.
 * Cada acción detectada incluye las entidades extraídas + flags de validación.
 */

export interface ParsedClient {
  type: "cliente";
  data: {
    nombre: string | null;
    apellido: string | null;
    email: string | null;
  };
  warnings: string[]; // ej: "falta apellido"
}

export interface ParsedMembership {
  type: "membresia";
  data: {
    cliente_nombre: string | null; // texto crudo, se resuelve después
    paquete: Package | null;
    paquete_raw: string | null; // si el msg dijo "10 clases" y no matchea
    precio: number | null;
    metodo_pago: UiPaymentMethod | null;
  };
  warnings: string[];
}

export interface ParsedReservation {
  type: "reserva";
  data: {
    cliente_nombre: string | null;
    clase: ClassType | null;
    clase_raw: string | null; // si el msg dijo algo fuera de catálogo
    fecha: string | null; // ISO YYYY-MM-DD
    hora: string | null; // HH:mm 24h
  };
  warnings: string[];
}

/**
 * Combo: 2 ó 3 acciones encadenadas en un solo mensaje. El parser detecta
 * automáticamente y devuelve un `kind` que indica qué sub-pasos aplican:
 *
 *  - "cliente+membresia"           → cliente NUEVO + su primera membresía,
 *                                    sin reserva. Ej: "crea cuenta Ana
 *                                    ana@x.com 4 sesiones transferencia".
 *
 *  - "membresia+reserva"           → cliente EXISTENTE en BD, le agrego
 *                                    paquete + lo agendo. Ej: "agrega 4
 *                                    sesiones a Mariana y agéndala mañana
 *                                    10am". `cliente_nombre` se usa para
 *                                    resolver el id (igual que las
 *                                    acciones standalone).
 *
 *  - "cliente+membresia+reserva"   → el caso completo. Ej: "crea cuenta
 *                                    Melania melania@x.com 4 sesiones
 *                                    transferencia, agenda hoy 6pm".
 *
 * En las dos variantes que crean cliente, `cliente` tiene nombre/apellido/
 * email y se inserta directo. En la variante de cliente existente, el
 * sub-objeto `cliente` se reemplaza por `cliente_nombre: string` (a resolver).
 *
 * El sub-objeto que no aplica al kind viene como `null` o ausente.
 */
export type ComboKind =
  | "cliente+membresia"
  | "membresia+reserva"
  | "cliente+membresia+reserva";

export interface ParsedCombo {
  type: "combo";
  data: {
    kind: ComboKind;
    /** Solo presente en kinds que crean cliente nuevo. */
    cliente?: {
      nombre: string | null;
      apellido: string | null;
      email: string | null;
    } | null;
    /** Solo presente en kinds con cliente existente (texto a resolver). */
    cliente_nombre?: string | null;
    membresia: {
      paquete: Package | null;
      paquete_raw: string | null;
      precio: number | null;
      metodo_pago: UiPaymentMethod | null;
    };
    /** Solo presente cuando el kind incluye reserva. */
    reserva?: {
      clase: ClassType | null;
      clase_raw: string | null;
      fecha: string | null;
      hora: string | null;
    } | null;
  };
  warnings: string[];
}

export type ParsedAction =
  | ParsedClient
  | ParsedMembership
  | ParsedReservation
  | ParsedCombo;

export interface ParseResult {
  intent: ActionType | "combo" | "unknown";
  parsed: ParsedAction | null;
  rawMessage: string;
  channel: Channel;
  rawResponse?: string; // para debug
  /**
   * Transcripción literal devuelta por Gemini cuando el input fue una nota
   * de voz. Para inputs de texto siempre es null. El webhook la guarda en
   * `raw_message` para que el resto del flow (UI, retry, etc) la trate como
   * si fuera un mensaje normal.
   */
  transcript?: string | null;
}

/**
 * Estado de cada sub-paso en una acción combo. Se persiste en
 * pending_actions.combo_progress como JSONB. Permite retry parcial.
 */
export type ComboStepStatus = "pending" | "done" | "failed";

/**
 * Estado de los sub-pasos. Cada slot puede ser `null` cuando el kind NO
 * incluye ese paso (ej: en "cliente+membresia" no hay reserva → reserva=null).
 * El executor y la UI tratan `null` como "no aplica" — se skipean.
 */
export interface ComboProgress {
  cliente:
    | { status: ComboStepStatus; fitune_id?: string | null; error?: string | null }
    | null;
  membresia: { status: ComboStepStatus; error?: string | null } | null;
  reserva: { status: ComboStepStatus; error?: string | null } | null;
}

/** Estado guardado en Supabase */
export interface PendingActionRow {
  id: string;
  type: ActionType;
  channel: Channel;
  raw_message: string;
  parsed_data: Record<string, unknown>;
  warnings: string[];
  status: "pending" | "confirmed" | "discarded" | "error" | "fitune_pending";
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
  fitune_response: Record<string, unknown> | null;
  fitune_error: string | null;
  confirm_payload: Record<string, unknown> | null;
  /** Solo presente cuando type='combo'. NULL para los otros types. */
  combo_progress: ComboProgress | null;
  /**
   * true cuando el mensaje original fue una nota de voz de WhatsApp.
   * `raw_message` contiene la transcripción que devolvió Gemini. La UI usa
   * este flag para pintar un indicador "🎤 Nota de voz" arriba del card.
   */
  is_voice_note: boolean;
}

/**
 * Row de la vista `clients_with_active_package`:
 * cliente + (si tiene) su membresía vigente y sesiones restantes.
 * `paquete_activo === null` significa que el cliente no tiene paquete vigente.
 * `sesiones_restantes === null` con `paquete_activo === 'Ilimitado'` = sin tope.
 */
export interface ClienteListItem {
  id: string;
  nombre: string;
  apellido: string;
  email: string;
  fitune_id: string | null;
  membership_id: string | null;
  paquete_activo: Package | null;
  sesiones_restantes: number | null;
  paquete_vence: string | null; // ISO date
  created_at: string | null; // fecha en que se agregó el cliente
  origen?: string | null; // fuente dominante (FitTune/Wellhub/TotalPass) por sus reservas
}

/** Fila completa de `memberships` para historial. */
export interface MembershipRow {
  id: string;
  client_id: string;
  paquete: Package;
  precio: number;
  metodo_pago: string;
  sesiones_totales: number | null;
  sesiones_usadas: number;
  fecha_inicio: string;
  fecha_fin: string;
  fitune_id: string | null;
  created_at: string;
}

/** Cliente completo + todas las membresías (historial). */
export interface ClienteDetalle extends ClienteListItem {
  apellido: string;
  created_at: string;
  memberships: MembershipRow[];
}

// ─── Agenda (calendario de clases) ──────────────────────────────────────────

/** Una persona reservada en un slot. */
export interface AgendaPerson {
  nombre: string;
  asistio: boolean; // Asistencia = "Asistió"
  cancelada: boolean; // Estado = "Cancelado"
  origen: string | null; // Wellhub / Totalpass / Webapp
}

/** Coach del roster (dato propio de la app, no viene de FitTune). */
export interface Coach {
  id: string;
  nombre: string;
  activo: boolean;
}

/** Un horario (slot) dentro de un día, con su ocupación. */
export interface AgendaSlot {
  hora: string; // "HH:mm"
  reservados: number; // reservas activas (no canceladas)
  capacidad: number;
  personas: AgendaPerson[]; // incluye canceladas (marcadas)
  coachId: string | null; // coach asignada a este slot (null = sin asignar)
  coachNombre: string | null; // nombre de la coach (para pintar sin re-lookup)
}

/** Un día de la agenda con su clase fija y sus slots. */
export interface AgendaDay {
  fecha: string; // YYYY-MM-DD
  diaLabel: string; // "Hoy" / "Mañana" / "Jueves 12"
  weekdayName: string; // "Jueves"
  clase: string | null; // clase fija del día (null = domingo/cerrado)
  cerrado: boolean;
  slots: AgendaSlot[];
  totalReservados: number;
}
