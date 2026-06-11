/**
 * nav.ts
 * Navegación robusta a deep-links de FitTune.
 *
 * Problema: en un browser "frío" (Steel/Browserbase, sesión nueva), FitTune a
 * veces bootea en su página default (`/admin/app/websites`) en vez de respetar
 * el deep-link que pedimos (p.ej. el reporte de contactos o la página de un
 * cliente). El route guard del SPA Vue corre antes de procesar la URL profunda y
 * redirige. Pasa de forma intermitente (depende del timing de hidratación).
 *
 * Fix: tras el goto, si la URL no contiene lo que esperábamos, re-navegamos.
 * Una vez que el SPA ya booteó, el client-side routing al deep-link sí pega.
 */

import type { Page } from "playwright-core";

/**
 * goto con reintento hasta aterrizar en una URL que contenga `expectIncludes`.
 * Devuelve true si lo logró; false si agotó los intentos (el caller decide si
 * seguir igual o abortar — normalmente seguimos y el siguiente paso dará su
 * propio diag).
 */
export async function gotoWithRetry(
  page: Page,
  url: string,
  expectIncludes: string,
  opts: { attempts?: number; label?: string; timeoutMs?: number } = {}
): Promise<boolean> {
  const attempts = opts.attempts ?? 3;
  const tag = opts.label ?? "fitune:nav";
  const timeout = opts.timeoutMs ?? 45_000;

  for (let i = 1; i <= attempts; i++) {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    // Settle para que el SPA bootee/redirija antes de decidir. El 1er intento
    // espera un poco más (boot completo); los reintentos menos (ya está caliente).
    await page.waitForTimeout(i === 1 ? 1_800 : 1_200);

    const current = page.url();
    if (current.includes(expectIncludes)) return true;

    console.warn(
      `[${tag}] intento ${i}/${attempts}: el SPA redirigió a ${current} ` +
        `(esperaba que incluyera "${expectIncludes}"); re-navegando...`
    );
  }

  console.warn(
    `[${tag}] no aterricé en "${expectIncludes}" tras ${attempts} intentos`
  );
  return false;
}
