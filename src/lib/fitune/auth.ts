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
import { FituneSessionExpiredError } from "./browser";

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
    throw new FituneSessionExpiredError(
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
    throw new FituneSessionExpiredError(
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
    throw new FituneSessionExpiredError(
      `URL inesperada tras goto home (url=${url}, title="${title}")`
    );
  }
}

/**
 * @deprecated Mantenido temporalmente para que código existente compile.
 * Equivale a `ensureFituneSession`.
 */
export const loginFitune = ensureFituneSession;
