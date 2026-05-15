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
