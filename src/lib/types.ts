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

export type ParsedAction = ParsedClient | ParsedMembership | ParsedReservation;

export interface ParseResult {
  intent: ActionType | "unknown";
  parsed: ParsedAction | null;
  rawMessage: string;
  channel: Channel;
  rawResponse?: string; // para debug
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
}
