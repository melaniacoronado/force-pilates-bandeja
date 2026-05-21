/**
 * Helpers de fecha conscientes de timezone.
 *
 * Force opera en horario de Monterrey (America/Mexico_City, UTC-6 sin DST).
 * Vercel runtime corre en UTC. Si calculamos "hoy" como
 * `new Date().toISOString().slice(0,10)`:
 *   - A las 18:00 MX = 00:00 UTC del día siguiente → "hoy" sale +1 día.
 *   - Gemini interpreta "mañana" como +2 desde el hoy real → reserva caía
 *     en el día equivocado (bug reportado por Mel el 2026-05-20).
 *
 * Usar SIEMPRE estas funciones en lugar de `toISOString().slice(0, 10)`
 * cuando lo que queremos es "el día calendario donde está el negocio".
 */

const FORCE_TZ = "America/Mexico_City";

/**
 * Retorna la fecha de hoy en Monterrey como string `YYYY-MM-DD`.
 *
 * Usa Intl.DateTimeFormat con `en-CA` porque ese locale formatea de fábrica
 * en `YYYY-MM-DD` — evita parseo manual de los partes. El TZ explícito
 * blinda contra el runtime (funciona igual en Vercel UTC o en la Mac de Mel).
 */
export function getMexicoToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: FORCE_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
