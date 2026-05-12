/**
 * browser.ts
 * Setup del browser para el ejecutor de FitTune.
 *
 * - En desarrollo (NODE_ENV=development): usa playwright instalado localmente
 *   → requiere: npx playwright install chromium
 * - En producción (Vercel): usa playwright-core + @sparticuz/chromium
 */

import type { Browser } from "playwright-core";

export async function getBrowser(): Promise<Browser> {
  if (process.env.NODE_ENV === "development") {
    // Dev: playwright completo instalado localmente
    const { chromium } = await import("playwright-core");
    return chromium.launch({ headless: true });
  }

  // Producción: Chromium ligero compatible con Vercel serverless
  const chromium = (await import("@sparticuz/chromium")).default;
  const { chromium: playwrightChromium } = await import("playwright-core");

  return playwrightChromium.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: true,
  });
}
