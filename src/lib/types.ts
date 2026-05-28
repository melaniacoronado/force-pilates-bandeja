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
 * Combo: las 3 acciones en un solo mensaje. Disparado por mensajes tipo
 * "Crear cuenta Melania melania@x.com membresía 4 Sesiones transferencia,
 *  agenda hoy 6 pm". El parser detecta automáticamente cuando el mensaje
 *  trae email + paquete + fecha/hora.
 *
 * Notar que `cliente` NO tiene `cliente_nombre` (se construye con nombre +
 * apellido) y que `membresia`/`reserva` tampoco — el cliente apenas se está
 * creando, no se resuelve contra la BD.
 */
export interface ParsedCombo {
  type: "combo";
  data: {
    cliente: {
      nombre: string | null;
      apellido: string | null;
      email: string | null;
    };
    membresia: {
      paquete: Package | null;
      paquete_raw: string | null;
      precio: number | null;
      metodo_pago: UiPaymentMethod | null;
    };
    reserva: {
      clase: ClassType | null;
      clase_raw: string | null;
      fecha: string | null;
      hora: string | null;
    };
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
}

/**
 * Estado de cada sub-paso en una acción combo. Se persiste en
 * pending_actions.combo_progress como JSONB. Permite retry parcial.
 */
export type ComboStepStatus = "pending" | "done" | "failed";

export interface ComboProgress {
  cliente: {
    status: ComboStepStatus;
    fitune_id?: string | null;
    error?: string | null;
  };
  membresia: {
    status: ComboStepStatus;
    error?: string | null;
  };
  reserva: {
    status: ComboStepStatus;
    error?: string | null;
  };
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
