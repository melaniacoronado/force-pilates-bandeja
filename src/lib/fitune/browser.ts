/**
 * browser.ts
 * Setup del browser para el ejecutor de FitTune.
 *
 * Arquitectura (post 2026-06-11):
 *  - En DEV (NODE_ENV=development): Playwright local headless.
 *  - En PROD (Vercel): un browser-cloud via CDP — browser headed en IP
 *    residencial con stealth para pasar Cloudflare Turnstile. Dos proveedores:
 *      · STEEL.DEV (preferido) — free tier de 100 horas/mes. `useProxy:true`
 *        activa su red de proxies residenciales (clave para Cloudflare).
 *      · Browserbase (fallback) — se usa solo si NO hay STEEL_API_KEY.
 *    Se elige por env: si STEEL_API_KEY está seteada, gana Steel. Para volver a
 *    Browserbase, basta borrar STEEL_API_KEY y dejar las BROWSERBASE_*.
 *
 * Por qué un browser-cloud (sea Steel o Browserbase):
 *  - admin.fitune.io está detrás de Cloudflare Turnstile.
 *  - El cookie `cf_clearance` está bindeado a la IP que lo generó. Aunque
 *    capturemos el storageState desde la Mac de Mel (IP residencial), Cloudflare
 *    lo rechaza cuando Vercel intenta usarlo desde IPs de datacenter.
 *  - Estos servicios corren browsers headed en IPs residenciales con stealth,
 *    así que Cloudflare los trata como humano y nos dejan pasar.
 *  - El storageState sigue siendo útil porque trae las cookies de SESIÓN de
 *    FitTune (las que dicen "esta persona ya está logueada"). El browser-cloud
 *    resuelve el Cloudflare; el storageState resuelve el login.
 *
 * Env vars en Vercel:
 *  - STEEL_API_KEY                          (preferido)
 *  - STEEL_SESSION_TIMEOUT_MS               (opcional, default 180000 = 3 min)
 *  - STEEL_PROXY_SERVER                     (opcional, BYOP — proxy residencial
 *                                            propio; FUNCIONA en plan gratis)
 *  - STEEL_USE_PROXY=true                   (opcional, proxy residencial managed
 *                                            de Steel; requiere plan pagado)
 *  - STEEL_SOLVE_CAPTCHA=true               (opcional, requiere plan pagado)
 *  - BROWSERBASE_API_KEY / BROWSERBASE_PROJECT_ID   (fallback)
 */

import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
} from "playwright-core";
import { createServiceClient } from "@/lib/supabase/server";
import { IS_DEMO } from "@/lib/demo";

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
// Steel gana si su key está seteada. Browserbase queda como fallback.
const USE_STEEL = !IS_DEV && !!process.env.STEEL_API_KEY;
const USE_BROWSERBASE =
  !IS_DEV &&
  !USE_STEEL &&
  !!process.env.BROWSERBASE_API_KEY &&
  !!process.env.BROWSERBASE_PROJECT_ID;

/** Respuesta (parcial) del endpoint REST de Steel al crear una sesión. */
interface SteelSession {
  id: string;
  sessionViewerUrl?: string;
}

/**
 * Crea una sesión en Steel.dev y devuelve su id. La URL CDP se arma aparte con
 * el apiKey + sessionId. `useProxy:true` activa proxies residenciales (incluido
 * en el free tier) — es lo que nos deja pasar Cloudflare Turnstile.
 */
async function createSteelSession(): Promise<SteelSession> {
  const apiKey = process.env.STEEL_API_KEY!;
  const timeout = Number.parseInt(
    process.env.STEEL_SESSION_TIMEOUT_MS ?? "180000",
    10
  );

  // ── Configuración de proxy/captcha por env (default = free-tier safe) ──────
  // OJO: en el plan Hobby (gratis) de Steel, los proxies residenciales MANEJADOS
  // y el captcha-solve NO están incluidos (son de planes pagados). Por eso el
  // default es SIN proxy (IP de datacenter + stealth), igual que la apuesta que
  // ya funcionaba con Browserbase free. Perillas:
  //   - STEEL_PROXY_SERVER: BYOP (trae tu propio proxy residencial). FUNCIONA en
  //     el plan gratis. Formato: http://user:pass@host:port
  //   - STEEL_USE_PROXY=true: proxies residenciales MANEJADOS de Steel (requiere
  //     plan Developer+).
  //   - STEEL_SOLVE_CAPTCHA=true: captcha-solve (requiere plan pagado).
  const body: Record<string, unknown> = { timeout };

  const byop = process.env.STEEL_PROXY_SERVER?.trim();
  let proxyMode = "OFF (datacenter)";
  if (byop) {
    body.useProxy = { server: byop };
    proxyMode = "BYOP";
  } else if (process.env.STEEL_USE_PROXY === "true") {
    body.useProxy = true;
    proxyMode = "managed-residential";
  }
  if (process.env.STEEL_SOLVE_CAPTCHA === "true") body.solveCaptcha = true;

  console.log(
    `[fitune:browser] Steel request proxy=${proxyMode} solveCaptcha=${
      body.solveCaptcha ? "ON" : "OFF"
    }`
  );

  const res = await fetch("https://api.steel.dev/v1/sessions", {
    method: "POST",
    headers: {
      "steel-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "<no body>");
    throw new Error(`Steel /v1/sessions falló: HTTP ${res.status} — ${text}`);
  }

  const data = (await res.json()) as SteelSession;
  if (!data?.id) {
    throw new Error(
      `Steel no devolvió id de sesión. Respuesta: ${JSON.stringify(data)}`
    );
  }
  return data;
}

/**
 * Libera una sesión de Steel para no quemar horas del free tier. Best-effort:
 * si falla, la sesión igual se auto-cierra por su `timeout`.
 */
async function releaseSteelSession(id: string): Promise<void> {
  const apiKey = process.env.STEEL_API_KEY;
  if (!apiKey) return;
  try {
    await fetch(`https://api.steel.dev/v1/sessions/${id}/release`, {
      method: "POST",
      headers: { "steel-api-key": apiKey },
    });
    console.log(`[fitune:browser] Steel session ${id} liberada`);
  } catch (e) {
    console.warn(
      `[fitune:browser] no se pudo liberar Steel session ${id}: ${
        e instanceof Error ? e.message : String(e)
      }`
    );
  }
}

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
  // Única puerta al browser: si algún camino olvida revisar el modo demo, se
  // detiene aquí en vez de llegar a FitTune.
  if (IS_DEMO) {
    throw new Error("Modo demo: FitTune está desactivado");
  }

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

  if (USE_STEEL) {
    console.log(
      "[fitune:browser] PROD: conectando a Steel.dev (proxy residencial + stealth)..."
    );
    const session = await createSteelSession();
    console.log(`[fitune:browser] Steel session id=${session.id}`);
    if (session.sessionViewerUrl) {
      console.log(`[fitune:browser] Session viewer: ${session.sessionViewerUrl}`);
    }

    const connectUrl = `wss://connect.steel.dev?apiKey=${encodeURIComponent(
      process.env.STEEL_API_KEY!
    )}&sessionId=${session.id}`;
    const browser = await chromium.connectOverCDP(connectUrl);
    // Steel pre-crea un context por sesión — usar ese en vez de newContext().
    const context = browser.contexts()[0] ?? (await browser.newContext());
    await injectStorageState(context, state);

    // Liberar la sesión de Steel cuando el caller cierre el browser (para no
    // quemar horas del free tier). Envolvemos browser.close sin tocar callers.
    const origClose = browser.close.bind(browser);
    browser.close = async () => {
      await releaseSteelSession(session.id);
      return origClose();
    };

    return { browser, context };
  }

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
