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
const FITUNE_LOGIN = "https://admin.fitune.io/login";

/**
 * Captura un snapshot diagnóstico del estado actual de la página y lo loggea.
 * Útil cuando un waitForSelector o waitForURL falla y no sabemos por qué.
 */
async function dumpPageState(page: Page, label: string): Promise<void> {
  const url = page.url();
  let title = "(no title)";
  let bodyText = "(no body)";
  let inputCount = 0;
  let inputAttrs = "";

  try {
    title = await page.title();
  } catch {}

  try {
    bodyText = await page.locator("body").innerText();
    bodyText = bodyText.slice(0, 400).replace(/\s+/g, " ").trim();
  } catch {}

  try {
    const inputs = await page.locator("input").all();
    inputCount = inputs.length;
    const sample: string[] = [];
    for (let i = 0; i < Math.min(inputs.length, 6); i++) {
      const type = (await inputs[i].getAttribute("type")) ?? "(no-type)";
      const name = (await inputs[i].getAttribute("name")) ?? "(no-name)";
      const id = (await inputs[i].getAttribute("id")) ?? "(no-id)";
      const placeholder =
        (await inputs[i].getAttribute("placeholder")) ?? "(no-placeholder)";
      sample.push(`type=${type}|name=${name}|id=${id}|ph=${placeholder}`);
    }
    inputAttrs = sample.join(" || ");
  } catch {}

  console.log(
    `[fitune:auth:diag] ${label} | url=${url} | title=${title} | inputs=${inputCount} | inputAttrs=[${inputAttrs}] | body="${bodyText}"`
  );
}

export async function loginFitune(page: Page): Promise<void> {
  const email = process.env.FITUNE_EMAIL;
  const password = process.env.FITUNE_PASSWORD;

  if (!email || !password) {
    throw new Error("Faltan env vars FITUNE_EMAIL y/o FITUNE_PASSWORD");
  }

  // Navegamos a la home; si hay cookie válida FitTune redirige a /app/...
  // Si no, redirige (o muestra) /login.
  await page.goto(FITUNE_HOME, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});

  await dumpPageState(page, "después de goto FITUNE_HOME");

  // Si la URL ya muestra /app/, ya estamos logueados — caso óptimo
  if (page.url().includes("/app/")) {
    console.log("[fitune:auth] Sesión activa (cookie válida), no se requiere login");
    return;
  }

  // Intentar encontrar el form de email con selectores amplios
  const emailSel =
    'input[type="email"], input[name="email"], input[id="email"], input[autocomplete="username"], input[autocomplete="email"]';
  const passSel =
    'input[type="password"], input[name="password"], input[id="password"], input[autocomplete="current-password"]';

  let emailVisible = await page
    .waitForSelector(emailSel, { timeout: 8_000, state: "visible" })
    .then(() => true)
    .catch(() => false);

  // Si no apareció el form en la home, navegar explícitamente a /login
  if (!emailVisible) {
    console.log("[fitune:auth] Form no visible en home, navegando a /login...");
    await page
      .goto(FITUNE_LOGIN, { waitUntil: "domcontentloaded", timeout: 45_000 })
      .catch(() => {});
    await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
    await dumpPageState(page, "después de goto FITUNE_LOGIN");

    emailVisible = await page
      .waitForSelector(emailSel, { timeout: 15_000, state: "visible" })
      .then(() => true)
      .catch(() => false);
  }

  if (!emailVisible) {
    await dumpPageState(page, "FALLA: no se encontró form de login");
    throw new Error(
      `No se encontró input de email en admin.fitune.io ni en /login (URL actual: ${page.url()})`
    );
  }

  console.log("[fitune:auth] Form de login detectado. URL:", page.url());

  // Llenar credenciales
  await page.fill(emailSel, email);
  await page.fill(passSel, password);
  console.log("[fitune:auth] Credenciales rellenadas, disparando submit...");

  // Probar varias estrategias de submit
  const submitCandidates: Array<{ name: string; fn: () => Promise<unknown> }> = [
    { name: "type=submit", fn: () => page.click('button[type="submit"]', { timeout: 2_000 }) },
    { name: 'role=button "iniciar sesión"', fn: () => page.getByRole("button", { name: /iniciar sesión/i }).click({ timeout: 2_000 }) },
    { name: 'role=button "entrar"', fn: () => page.getByRole("button", { name: /entrar/i }).click({ timeout: 2_000 }) },
    { name: 'role=button "log in"', fn: () => page.getByRole("button", { name: /log\s*in/i }).click({ timeout: 2_000 }) },
    { name: 'role=button "sign in"', fn: () => page.getByRole("button", { name: /sign\s*in/i }).click({ timeout: 2_000 }) },
    { name: "Enter en password", fn: () => page.focus(passSel).then(() => page.keyboard.press("Enter")) },
  ];

  let clicked = false;
  for (const attempt of submitCandidates) {
    try {
      await attempt.fn();
      clicked = true;
      console.log(`[fitune:auth] Submit disparado via: ${attempt.name}`);
      break;
    } catch {
      // próximo candidato
    }
  }
  if (!clicked) {
    await dumpPageState(page, "FALLA: ningún submit funcionó");
    throw new Error("No se pudo disparar el submit del login");
  }

  // Esperar a señal de éxito
  try {
    await Promise.race([
      page.waitForURL("**/app/**", { timeout: 25_000 }),
      page.waitForURL(/admin\.fitune\.io\/(?!login|$).+/, { timeout: 25_000 }),
      page.waitForSelector('nav, aside, [role="navigation"]', {
        timeout: 25_000,
        state: "visible",
      }),
    ]);
  } catch (err) {
    await dumpPageState(page, "FALLA: login no redirigió después de submit");
    throw err;
  }

  console.log("[fitune:auth] Login exitoso. URL final:", page.url());
}
