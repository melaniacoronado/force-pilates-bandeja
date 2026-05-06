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

export const PAYMENT_METHODS = ["Transferencia", "Efectivo"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const CHANNELS = ["whatsapp", "instagram"] as const;
export type Channel = (typeof CHANNELS)[number];

export const ACTION_TYPES = ["cliente", "membresia", "reserva"] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/** Vigencia estándar de cualquier paquete (1 mes desde fecha de compra). */
export const PACKAGE_VALIDITY_DAYS = 30;
