/**
 * demo.ts — modo demo.
 *
 * El estudio ya no tiene cuenta de FitTune, así que el último paso del flujo no
 * tiene contra qué ejecutarse. Con NEXT_PUBLIC_DEMO_MODE=true todo lo demás
 * corre de verdad (WhatsApp, parser, bandeja, base de datos) y solo se simula
 * lo que tocaría FitTune.
 *
 * Lleva prefijo NEXT_PUBLIC_ porque la UI tiene que avisar que es simulación.
 * Next lo resuelve en build: cambiarlo en Vercel requiere un redeploy.
 */
export const IS_DEMO = process.env.NEXT_PUBLIC_DEMO_MODE === "true";

/** Lo que tarda el paso simulado: suficiente para que se vea el progreso. */
const SIMULATED_STEP_MS = 900;

/** Sustituye a una acción de FitTune. Mismo contrato que las reales. */
export async function simulateFituneStep(step: string): Promise<{ ok: true }> {
  console.log(`[demo] ${step}: paso de FitTune simulado`);
  await new Promise((resolve) => setTimeout(resolve, SIMULATED_STEP_MS));
  return { ok: true };
}

/** Lo que se guarda en `pending_actions.fitune_response` al completar. */
export function fituneSuccessResponse(): Record<string, unknown> {
  return IS_DEMO ? { simulated: true } : {};
}
