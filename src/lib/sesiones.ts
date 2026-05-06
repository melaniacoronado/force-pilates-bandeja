import type { Package } from "./catalog";

/**
 * Convierte el paquete a sesiones totales.
 * `null` significa Ilimitado (no se descuenta).
 */
export function sesionesFromPaquete(paquete: Package): number | null {
  switch (paquete) {
    case "Sesión Prueba":
    case "1 Sesión":
      return 1;
    case "4 Sesiones":
      return 4;
    case "8 Sesiones":
      return 8;
    case "12 Sesiones":
      return 12;
    case "16 Sesiones":
      return 16;
    case "Ilimitado":
      return null;
  }
}
