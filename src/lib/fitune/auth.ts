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

  console.log("[fitune:auth] Iniciando login en FitTune. URL actual:", page.url());

  // Llenar formulario de login — esperar selectores explícitamente primero
  const emailSel = 'input[type="email"], input[name="email"]';
  const passSel = 'input[type="password"], input[name="password"]';

  await page.waitForSelector(emailSel, { timeout: 10_000 });
  await page.fill(emailSel, email);
  await page.fill(passSel, password);
  console.log("[fitune:auth] Credenciales rellenadas, buscando botón submit...");

  // Probar varios selectores para el botón submit — FitTune puede usar un <button>
  // sin type="submit" con un onClick en JS, o el texto puede variar.
  const submitCandidates: Array<() => Promise<unknown>> = [
    () => page.click('button[type="submit"]', { timeout: 2_000 }),
    () => page.getByRole("button", { name: /iniciar sesión/i }).click({ timeout: 2_000 }),
    () => page.getByRole("button", { name: /entrar/i }).click({ timeout: 2_000 }),
    () => page.getByRole("button", { name: /log\s*in/i }).click({ timeout: 2_000 }),
    () => page.getByRole("button", { name: /sign\s*in/i }).click({ timeout: 2_000 }),
    // Último recurso: Enter en el campo de password
    () => page.focus(passSel).then(() => page.keyboard.press("Enter")),
  ];

  let clicked = false;
  for (const attempt of submitCandidates) {
    try {
      await attempt();
      clicked = true;
      console.log("[fitune:auth] Submit disparado");
      break;
    } catch {
      // próximo candidato
    }
  }
  if (!clicked) {
    throw new Error("No se pudo encontrar botón de submit del login");
  }

  // Esperar a que el login surta efecto: URL /app/, o cambio de URL fuera de la página de login,
  // o aparición de un selector que solo existe estando logueado.
  try {
    await Promise.race([
      page.waitForURL("**/app/**", { timeout: 20_000 }),
      page.waitForURL(/admin\.fitune\.io\/(?!$).+/, { timeout: 20_000 }),
      page.waitForSelector('nav, aside, [role="navigation"]', { timeout: 20_000 }),
    ]);
  } catch (err) {
    // Capturar snapshot del estado para debugging
    const finalUrl = page.url();
    const visibleText = await page
      .locator("body")
      .innerText()
      .then((t) => t.slice(0, 500))
      .catch(() => "(no se pudo leer body)");
    console.error(
      "[fitune:auth] Login NO redirigió. URL final:",
      finalUrl,
      "| Texto visible (500 chars):",
      visibleText.replace(/\s+/g, " ")
    );
    throw err;
  }

  console.log("[fitune:auth] Login exitoso. URL:", page.url());
}
