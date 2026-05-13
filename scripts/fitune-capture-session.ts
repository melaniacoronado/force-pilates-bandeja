/**
 * scripts/fitune-capture-session.ts
 *
 * Captura un storageState de Playwright tras un login HUMANO en admin.fitune.io
 * y lo sube a Supabase (tabla `fitune_sessions`, row id=1).
 *
 * Por qué: admin.fitune.io está protegido por Cloudflare Turnstile, que bloquea
 * a Playwright headless desde IPs de Vercel. Solución: loguearse a mano una vez
 * desde una IP residencial (la laptop de Mel), capturar cookies + localStorage,
 * y dejar que Vercel arranque su Chromium ya autenticado.
 *
 * Cómo correrlo:
 *   1. Asegúrate de tener instalado:
 *        npm install --save-dev playwright tsx dotenv
 *        npx playwright install chromium
 *   2. Copia las env vars de Vercel a un .env.local (o pásalas inline):
 *        NEXT_PUBLIC_SUPABASE_URL
 *        SUPABASE_SERVICE_ROLE_KEY
 *   3. Corre:
 *        npm run fitune:capture
 *
 * Lo que pasa:
 *   - Se abre Chromium VISIBLE en https://admin.fitune.io/login
 *   - Tú completas Turnstile + tecleas correo + password como humana
 *   - El script detecta cuando la URL llega a /app/... → captura storageState
 *   - Se hace UPSERT en `public.fitune_sessions` (id=1)
 *
 * Cuándo re-correrlo:
 *   - Cuando un action en /bandeja falla con "Sesión FitTune expirada"
 *   - Idealmente cada 1-2 semanas como preventivo
 */

import dotenv from "dotenv";
import path from "path";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";

// Cargar .env.local (convención Next.js) primero; fallback a .env.
// `dotenv/config` por defecto solo lee .env, así que cargamos explícito.
const envLocalPath = path.resolve(process.cwd(), ".env.local");
const envPath = path.resolve(process.cwd(), ".env");
const localRes = dotenv.config({ path: envLocalPath });
const envRes = dotenv.config({ path: envPath });
console.log(
  `[env] cwd=${process.cwd()} | .env.local=${localRes.error ? "no encontrado" : "OK"} | .env=${envRes.error ? "no encontrado" : "OK"}`
);

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error(
    "✗ Faltan env vars NEXT_PUBLIC_SUPABASE_URL y/o SUPABASE_SERVICE_ROLE_KEY."
  );
  console.error("  Tip: copia los valores de Vercel y agrégalos a .env.local");
  process.exit(1);
}

async function main() {
  console.log("→ Lanzando Chrome REAL (no el Chromium de Playwright)...");
  console.log("  (Cloudflare Turnstile detecta a Chromium con Playwright. Usamos");
  console.log("   tu Chrome instalado + flags anti-detección para pasar el challenge.)");

  // channel: "chrome" → usa /Applications/Google Chrome.app/...
  // ignoreDefaultArgs: ["--enable-automation"] → quita la banner "Chrome is being controlled..."
  //   y la flag que Cloudflare usa para detectar automation
  // --disable-blink-features=AutomationControlled → quita navigator.webdriver = true
  const browser = await chromium.launch({
    headless: false,
    channel: "chrome",
    args: ["--disable-blink-features=AutomationControlled"],
    ignoreDefaultArgs: ["--enable-automation"],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 820 },
    // user-agent estándar de macOS Chrome — más probable de pasar Turnstile que el default de Playwright
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  });

  // Limpiar navigator.webdriver antes de cargar cualquier página
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });

  const page = await context.newPage();

  // Navegar a la raíz: FitTune redirige solo al form de login si no hay sesión.
  // /login directo puede dar 404 si la ruta no existe como tal en su router.
  console.log("→ Abriendo https://admin.fitune.io/");
  try {
    await page.goto("https://admin.fitune.io/", {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
  } catch (err) {
    console.error(
      "✗ No se pudo cargar admin.fitune.io. ¿Tienes internet? ¿El dominio responde?"
    );
    console.error("  Detalle:", err instanceof Error ? err.message : err);
    await browser.close();
    process.exit(5);
  }
  console.log("  URL actual tras el goto:", page.url());

  console.log("");
  console.log("─────────────────────────────────────────────────");
  console.log("ACCIÓN MANUAL REQUERIDA:");
  console.log(
    "  1. Completa el challenge de Cloudflare si aparece (puede ser invisible)"
  );
  console.log("  2. Llena email + password de FitTune");
  console.log("  3. Click en Iniciar sesión");
  console.log("");
  console.log("Esperando hasta que la URL contenga '/app/' (timeout 10 min)...");
  console.log("─────────────────────────────────────────────────");
  console.log("");

  try {
    await page.waitForURL("**/app/**", { timeout: 10 * 60_000 });
  } catch {
    console.error("✗ Timeout: no se detectó URL /app/ en 10 minutos. Abortando.");
    await browser.close();
    process.exit(2);
  }

  console.log("✓ Login detectado. URL actual:", page.url());
  console.log("→ Capturando storageState (cookies + localStorage)...");

  const state = await context.storageState();
  await browser.close();

  const cookieCount = state.cookies.length;
  const originCount = state.origins.length;
  console.log(`  cookies=${cookieCount}  origins=${originCount}`);

  if (cookieCount === 0) {
    console.error("✗ storageState vacío. ¿Te logueaste de verdad?");
    process.exit(3);
  }

  console.log("→ Guardando en Supabase (tabla fitune_sessions, id=1)...");
  const supabase = createClient(SUPABASE_URL!, SERVICE_ROLE!, {
    auth: { persistSession: false },
  });

  const { error } = await supabase.from("fitune_sessions").upsert(
    {
      id: 1,
      state,
      captured_at: new Date().toISOString(),
      notes: `cookies=${cookieCount} origins=${originCount}`,
    },
    { onConflict: "id" }
  );

  if (error) {
    console.error("✗ Error guardando en Supabase:", error.message);
    process.exit(4);
  }

  console.log("");
  console.log("✓✓✓ Sesión guardada. Vercel ahora puede ejecutar acciones de FitTune.");
  console.log("    Re-corre este script cuando expire (probablemente en 1-2 semanas).");
}

main().catch((err) => {
  console.error("✗ Fallo inesperado:", err);
  process.exit(99);
});
