/**
 * auth.ts
 * Verifica que la sesión persistida de FitTune (cargada vía storageState
 * desde Supabase en `browser.ts`) sigue siendo válida.
 *
 * Ya NO intentamos login con email/password porque Cloudflare Turnstile bloquea
 * a Playwright headless desde Vercel. El login lo hace Mel manualmente desde su
 * Mac con el script `scripts/fitune-capture-session.ts`.
 */

import type { Page } from "playwright-core";
import { throwSessionExpired } from "./session-alert";

const FITUNE_HOME = "https://admin.fitune.io";

/**
 * Navega al home y comprueba que la sesión persistida está activa.
 * Si vemos página de login, challenge de Cloudflare, o cualquier indicio de
 * sesión muerta → tira `FituneSessionExpiredError`.
 */
export async function ensureFituneSession(page: Page): Promise<void> {
  await page.goto(FITUNE_HOME, {
    waitUntil: "domcontentloaded",
    timeout: 45_000,
  });
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});

  // Dar un margen para redirects + SPA boot
  await page.waitForTimeout(1_500);

  const url = page.url();
  let title = "(no title)";
  try {
    title = await page.title();
  } catch {}

  // Detección de Cloudflare challenge — Turnstile suele dejar el title como "Just a moment..."
  if (/just a moment/i.test(title) || url.includes("__cf_chl_")) {
    await throwSessionExpired(
      `Cloudflare challenge activo (title="${title}", url=${url})`
    );
  }

  // Si la URL está en /app/..., la sesión está activa
  if (url.includes("/app/")) {
    console.log("[fitune:auth] Sesión activa via storageState. URL:", url);
    return;
  }

  // Si vemos /login o cualquier otra URL fuera de /app/, la sesión expiró
  if (url.includes("/login") || url === `${FITUNE_HOME}/` || url === FITUNE_HOME) {
    await throwSessionExpired(
      `redirigido a página pre-login (url=${url}, title="${title}")`
    );
  }

  // Caso raro: URL distinta de /app/, /login, y no es Cloudflare.
  // Damos una última oportunidad: esperar a que /app/ aparezca por SPA navigation.
  try {
    await page.waitForURL("**/app/**", { timeout: 8_000 });
    console.log(
      "[fitune:auth] Sesión activa tras espera SPA. URL:",
      page.url()
    );
  } catch {
    await throwSessionExpired(
      `URL inesperada tras goto home (url=${url}, title="${title}")`
    );
  }
}

/**
 * Variante SIN navegación: valida la sesión sobre la página YA navegada (p.ej.
 * el flujo de export ya hizo `page.goto(<reporte>)`). Evita la navegación extra
 * al home — que pasa por Cloudflare y cuesta ~10-15s en Browserbase — cuando ya
 * vamos directo al destino. Úsala DESPUÉS de navegar a una URL bajo /app/.
 *
 * Lanza `FituneSessionExpiredError` si ve login o challenge de Cloudflare.
 */
export async function assertFituneSessionOnPage(page: Page): Promise<void> {
  // Margen corto para redirects / boot del SPA.
  await page.waitForTimeout(800);

  let url = page.url();
  let title = "(no title)";
  try {
    title = await page.title();
  } catch {}

  if (/just a moment/i.test(title) || url.includes("__cf_chl_")) {
    await throwSessionExpired(
      `Cloudflare challenge activo (title="${title}", url=${url})`
    );
  }

  if (url.includes("/app/")) {
    console.log("[fitune:auth] Sesión activa (check in-page). URL:", url);
    return;
  }

  if (url.includes("/login")) {
    await throwSessionExpired(
      `redirigido a login (url=${url}, title="${title}")`
    );
  }

  // Última oportunidad: esperar a que el SPA aterrice en /app/.
  try {
    await page.waitForURL("**/app/**", { timeout: 8_000 });
    url = page.url();
    console.log("[fitune:auth] Sesión activa tras espera SPA. URL:", url);
  } catch {
    await throwSessionExpired(
      `URL inesperada (url=${url}, title="${title}")`
    );
  }
}

/**
 * @deprecated Mantenido temporalmente para que código existente compile.
 * Equivale a `ensureFituneSession`.
 */
export const loginFitune = ensureFituneSession;
