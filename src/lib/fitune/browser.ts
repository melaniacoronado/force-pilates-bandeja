/**
 * browser.ts
 * Setup del browser para el ejecutor de FitTune.
 *
 * Arquitectura (post 2026-05-13):
 *  - En DEV (NODE_ENV=development): Playwright local headless.
 *  - En PROD (Vercel): Browserbase via CDP — browser headed en proxy residencial
 *    con stealth para pasar Cloudflare Turnstile.
 *
 * Por qué Browserbase:
 *  - admin.fitune.io está detrás de Cloudflare Turnstile.
 *  - El cookie `cf_clearance` está bindeado a la IP que lo generó. Aunque
 *    capturemos el storageState desde la Mac de Mel (IP residencial), Cloudflare
 *    lo rechaza cuando Vercel intenta usarlo desde IPs de datacenter.
 *  - Browserbase corre browsers headed en IPs residenciales con stealth headers,
 *    así que Cloudflare lo trata como humano y nos deja pasar.
 *  - El storageState sigue siendo útil porque trae las cookies de SESIÓN de
 *    FitTune (las que dicen "esta persona ya está logueada"). Browserbase
 *    resuelve el Cloudflare; el storageState resuelve el login.
 *
 * Env vars requeridas en Vercel:
 *  - BROWSERBASE_API_KEY
 *  - BROWSERBASE_PROJECT_ID
 */

import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
} from "playwright-core";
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

const IS_DEV = process.env.NODE_ENV === "development";
const USE_BROWSERBASE =
  !IS_DEV &&
  !!process.env.BROWSERBASE_API_KEY &&
  !!process.env.BROWSERBASE_PROJECT_ID;

/** Respuesta del endpoint REST de Browserbase para crear sesión. */
interface BrowserbaseSession {
  id: string;
  connectUrl: string;
}

/**
 * Crea una sesión en Browserbase y devuelve la URL CDP para conectarnos.
 *
 * `BROWSERBASE_USE_PROXIES=true` activa proxies residenciales (requiere plan
 * pagado). Sin proxies igual hay stealth integrado, así que primero probamos
 * sin pagar.
 */
async function createBrowserbaseSession(): Promise<BrowserbaseSession> {
  const apiKey = process.env.BROWSERBASE_API_KEY!;
  const projectId = process.env.BROWSERBASE_PROJECT_ID!;
  const useProxies = process.env.BROWSERBASE_USE_PROXIES === "true";

  const body: Record<string, unknown> = {
    projectId,
    browserSettings: {
      blockAds: true,
      viewport: { width: 1280, height: 820 },
    },
    keepAlive: false,
  };
  if (useProxies) body.proxies = true;

  console.log(
    `[fitune:browser] Browserbase request proxies=${useProxies ? "ON" : "OFF"}`
  );

  const res = await fetch("https://api.browserbase.com/v1/sessions", {
    method: "POST",
    headers: {
      "x-bb-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "<no body>");
    throw new Error(
      `Browserbase /v1/sessions falló: HTTP ${res.status} — ${text}`
    );
  }

  const data = (await res.json()) as { id: string; connectUrl: string };
  if (!data.connectUrl) {
    throw new Error(
      `Browserbase no devolvió connectUrl. Respuesta: ${JSON.stringify(data)}`
    );
  }
  return data;
}

/**
 * Inyecta cookies + localStorage del storageState en un context pre-existente.
 * Necesario porque Browserbase nos da un context ya creado vía CDP — no podemos
 * pasarle `storageState` en el constructor como sí podemos con Playwright local.
 */
async function injectStorageState(
  context: BrowserContext,
  state: Exclude<BrowserContextOptions["storageState"], string | undefined>
): Promise<void> {
  if (state?.cookies?.length) {
    await context.addCookies(state.cookies);
    console.log(
      `[fitune:browser] ${state.cookies.length} cookies inyectadas en context`
    );
  }
  if (state?.origins?.length) {
    for (const origin of state.origins) {
      const items = origin.localStorage ?? [];
      if (!items.length) continue;
      await context.addInitScript(
        (entries: Array<{ name: string; value: string }>) => {
          for (const e of entries) {
            try {
              localStorage.setItem(e.name, e.value);
            } catch {
              // ignore — algunos navegadores pueden bloquear ciertos keys
            }
          }
        },
        items
      );
    }
    console.log(
      `[fitune:browser] localStorage init-scripts agregados para ${state.origins.length} origins`
    );
  }
}

/**
 * Lanza un browser local (dev) o se conecta a Browserbase (prod) y devuelve
 * un context ya con el storageState de Supabase inyectado.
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

  const state = data.state as Exclude<
    BrowserContextOptions["storageState"],
    string | undefined
  >;

  console.log(
    `[fitune:browser] storageState cargado de Supabase, capturado=${data.captured_at}`
  );

  const { chromium } = await import("playwright-core");

  if (USE_BROWSERBASE) {
    console.log(
      "[fitune:browser] PROD: conectando a Browserbase (proxy residencial + stealth)..."
    );
    const session = await createBrowserbaseSession();
    console.log(`[fitune:browser] Browserbase session id=${session.id}`);

    const browser = await chromium.connectOverCDP(session.connectUrl);
    // Browserbase pre-crea un default context — usar ese en vez de newContext()
    const context = browser.contexts()[0] ?? (await browser.newContext());
    await injectStorageState(context, state);
    // Útil para debugging visual: abrir esta URL en una pestaña para ver lo
    // que Browserbase está renderizando en tiempo real.
    console.log(
      `[fitune:browser] Session viewer: https://www.browserbase.com/sessions/${session.id}`
    );
    return { browser, context };
  }

  // DEV: Playwright local
  console.log("[fitune:browser] DEV: lanzando Chromium local headless...");
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    storageState: state,
    viewport: { width: 1280, height: 820 },
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  });
  return { browser, context };
}

/** Mantiene compatibilidad con código viejo si lo hubiera. */
export async function getBrowser(): Promise<Browser> {
  const { browser } = await getAuthenticatedContext();
  return browser;
}
