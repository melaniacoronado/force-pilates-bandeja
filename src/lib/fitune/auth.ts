/**
 * auth.ts
 * Maneja el login de Fátima en FitTune.
 *
 * Estrategia: login fresco en cada ejecución.
 * Mejora futura: persistir cookies en Supabase para reutilizar sesión.
 *
 * Requiere env vars:
 *   FITUNE_EMAIL    — correo de Fátima en FitTune
 *   FITUNE_PASSWORD — contraseña de Fátima en FitTune
 */

import type { Page } from "playwright-core";

const FITUNE_HOME = "https://admin.fitune.io";

export async function loginFitune(page: Page): Promise<void> {
  const email = process.env.FITUNE_EMAIL;
  const password = process.env.FITUNE_PASSWORD;

  if (!email || !password) {
    throw new Error(
      "Faltan env vars FITUNE_EMAIL y/o FITUNE_PASSWORD"
    );
  }

  // Navegar al home — si no hay sesión, FitTune redirige a login
  // NOTA: usamos `domcontentloaded` en lugar de `networkidle` porque admin.fitune.io
  // mantiene conexiones abiertas (websockets/analytics) y networkidle nunca resuelve
  // en serverless, causando timeout en 30s.
  await page.goto(FITUNE_HOME, { waitUntil: "domcontentloaded", timeout: 45_000 });

  // Esperar a que aparezca el form de login O bien que la URL indique sesión activa
  await Promise.race([
    page.waitForSelector('input[type="email"], input[name="email"]', { timeout: 20_000 }),
    page.waitForURL("**/app/**", { timeout: 20_000 }),
  ]);

  // Si ya estamos logueados (cookie válida), no hay que hacer nada
  if (page.url().includes("/app/")) {
    console.log("[fitune:auth] Sesión activa, no se requiere login");
    return;
  }

  console.log("[fitune:auth] Iniciando login en FitTune...");

  // Llenar formulario de login
  await page.fill('input[type="email"], input[name="email"]', email);
  await page.fill('input[type="password"], input[name="password"]', password);
  await page.click('button[type="submit"]');

  // Esperar a que cargue el dashboard
  await page.waitForURL("**/app/**", { timeout: 20_000 });

  console.log("[fitune:auth] Login exitoso");
}
