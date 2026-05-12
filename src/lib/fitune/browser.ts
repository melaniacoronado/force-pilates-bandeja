/**
 * browser.ts
 * Setup del browser para el ejecutor de FitTune.
 *
 * - En desarrollo (NODE_ENV=development): usa playwright instalado localmente
 *   → requiere: npx playwright install chromium
 * - En producción (Vercel): usa playwright-core + @sparticuz/chromium
 *
 * IMPORTANTE: admin.fitune.io está protegido por Cloudflare Turnstile. Playwright
 * headless desde IPs de Vercel es bloqueado siempre. La solución es persistir
 * un storageState capturado manualmente desde la laptop de Mel
 * (ver `scripts/fitune-capture-session.ts`) y arrancar el contexto del browser
 * ya autenticado para no tocar el challenge.
 */

import type { Browser, BrowserContext } from "playwright-core";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * Error lanzado cuando la sesión persistida no existe o está vencida.
 * Los executors lo capturan para mostrar un mensaje accionable en /bandeja.
 */
export class FituneSessionExpiredError extends Error {
  constructor(reason: string) {
    super(
      `Sesión de FitTune expirada o no inicializada (${reason}). Corre 'npm run fitune:capture' desde la laptop de Mel para regenerarla.`
    );
    this.name = "FituneSessionExpiredError";
  }
}

async function launchBrowser(): Promise<Browser> {
  if (process.env.NODE_ENV === "development") {
    const { chromium } = await import("playwright-core");
    return chromium.launch({ headless: true });
  }

  const chromium = (await import("@sparticuz/chromium")).default;
  const { chromium: playwrightChromium } = await import("playwright-core");

  return playwrightChromium.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: true,
  });
}

/** Mantiene compatibilidad con código viejo si lo hubiera. */
export async function getBrowser(): Promise<Browser> {
  return launchBrowser();
}

/**
 * Lanza el browser, descarga el storageState de Supabase y crea un context
 * autenticado en admin.fitune.io.
 *
 * Cleanup: el caller debe llamar `browser.close()` en `finally`.
 */
export async function getAuthenticatedContext(): Promise<{
  browser: Browser;
  context: BrowserContext;
}> {
  const supabase = createServiceClient();

  const { data, error } = await supabase
    .from("fitune_sessions")
    .select("state, captured_at")
    .eq("id", 1)
    .maybeSingle();

  if (error) {
    throw new FituneSessionExpiredError(
      `error consultando supabase: ${error.message}`
    );
  }
  if (!data) {
    throw new FituneSessionExpiredError("no existe row en fitune_sessions");
  }

  const state = data.state as Parameters<Browser["newContext"]>[0] extends infer T
    ? T extends { storageState?: infer S }
      ? S
      : never
    : never;

  console.log(
    `[fitune:browser] storageState cargado de Supabase, capturado=${data.captured_at}`
  );

  const browser = await launchBrowser();
  const context = await browser.newContext({
    storageState: state as unknown as Parameters<
      Browser["newContext"]
    >[0]["storageState"],
    viewport: { width: 1280, height: 820 },
    // Mantener el mismo user-agent que usó el script de captura ayuda a no levantar sospechas
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  });

  return { browser, context };
}
