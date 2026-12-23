import { timingSafeEqual } from "node:crypto";

/**
 * Compara dos secretos en tiempo constante.
 *
 * Con `a === b`, JavaScript corta en el primer carácter distinto, así que el
 * tiempo de respuesta delata cuántos caracteres del secreto se acertaron.
 * Repitiendo la llamada se puede reconstruir el secreto byte por byte. Es un
 * ataque poco práctico sobre la red pública, pero el arreglo cuesta tres
 * líneas y aquí los secretos protegen los endpoints que disparan el sync.
 *
 * `timingSafeEqual` exige buffers del mismo largo, así que la diferencia de
 * longitud se resuelve antes — eso sí filtra el largo del secreto, que no es
 * información sensible.
 */
export function secretsMatch(
  received: string | null | undefined,
  expected: string | null | undefined
): boolean {
  // Falla cerrado: un secreto sin configurar nunca autoriza.
  if (!received || !expected) return false;

  const a = Buffer.from(received, "utf8");
  const b = Buffer.from(expected, "utf8");

  if (a.length !== b.length) return false;

  return timingSafeEqual(a, b);
}
