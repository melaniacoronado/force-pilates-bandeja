/**
 * Catálogo de Force Pilates Studio.
 * Es la única fuente de verdad usada por el parser y validaciones.
 * Cuando se agreguen clases o paquetes, basta con tocar este archivo.
 */

export const PACKAGES = [
  "Sesión Prueba",
  "1 Sesión",
  "4 Sesiones",
  "8 Sesiones",
  "12 Sesiones",
  "16 Sesiones",
  "Ilimitado",
] as const;
export type Package = (typeof PACKAGES)[number];

export const CLASSES = [
  "Buns of Steel",
  "Upper Body",
  "Fire Up",
  "Mat Pilates",
  "Breathe & Stretch",
  "Shuffle",
] as const;
export type ClassType = (typeof CLASSES)[number];

/**
 * TODOS los métodos de pago válidos en la BD (debe coincidir con el enum
 * `payment_method` en Supabase). Úsalo solo para tipar — no para listas en UI.
 */
export const ALL_PAYMENT_METHODS = [
  "Transferencia",
  "Efectivo",
  "Tarjeta",
] as const;
export type PaymentMethod = (typeof ALL_PAYMENT_METHODS)[number];

/**
 * Métodos de pago expuestos a Fátima en /bandeja y al parser de IA.
 * "Tarjeta" se omite a propósito: solo se usa para inserts manuales
 * (back-office), nunca se selecciona desde la bandeja.
 */
export const PAYMENT_METHODS = [
  "Transferencia",
  "Efectivo",
] as const satisfies readonly PaymentMethod[];

/**
 * Subset estrecho: lo que la UI y el parser realmente manejan.
 * Tipa formularios, payloads del bandeja y el executor de FitTune.
 */
export type UiPaymentMethod = (typeof PAYMENT_METHODS)[number];

export const CHANNELS = ["whatsapp", "instagram"] as const;
export type Channel = (typeof CHANNELS)[number];

export const ACTION_TYPES = ["cliente", "membresia", "reserva"] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/** Vigencia estándar de cualquier paquete (1 mes desde fecha de compra). */
export const PACKAGE_VALIDITY_DAYS = 30;

/**
 * Horario semanal de Force — la clase del día es fija.
 * Índice: 0=Domingo, 1=Lunes, ... 6=Sábado (mismo orden que Date.getDay()).
 * Domingo es `null` porque el estudio no abre.
 *
 * Si se cambia el horario semanal (ej: se mueve Fire Up a otro día), basta
 * con tocar este array — el parser y la UI lo leen de aquí.
 */
export const WEEKLY_SCHEDULE: readonly (ClassType | null)[] = [
  null,                // Domingo — cerrado
  "Buns of Steel",     // Lunes
  "Upper Body",        // Martes
  "Fire Up",           // Miércoles
  "Mat Pilates",       // Jueves
  "Breathe & Stretch", // Viernes
  "Shuffle",           // Sábado
] as const;

/**
 * Dado un string YYYY-MM-DD, devuelve la clase de Force que toca ese día
 * de la semana (o null si es domingo / fecha inválida).
 *
 * Importante: parsea componentes manualmente para evitar el bug de
 * `new Date("2026-05-15")` que se interpreta como UTC y termina dando el día
 * anterior en zonas como CDMX (UTC-6). Acá usamos el constructor con (y,m,d)
 * que sí toma local time.
 */
export function inferClassByWeekday(isoDate: string): ClassType | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const [, y, m, d] = match;
  const local = new Date(Number(y), Number(m) - 1, Number(d));
  if (Number.isNaN(local.getTime())) return null;
  return WEEKLY_SCHEDULE[local.getDay()] ?? null;
}

/** Nombre del día de la semana en español, para warnings legibles. */
const WEEKDAY_LABEL = [
  "domingo",
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábado",
] as const;

export function weekdayLabel(isoDate: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const [, y, m, d] = match;
  const local = new Date(Number(y), Number(m) - 1, Number(d));
  if (Number.isNaN(local.getTime())) return null;
  return WEEKDAY_LABEL[local.getDay()];
}
