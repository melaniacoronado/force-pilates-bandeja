/**
 * export-memberships.ts
 * Baja las membresías de FitTune desde el reporte
 *   Analítica → Reportes → "Membresías y packs"
 *   URL: https://admin.fitune.io/admin/app/custom-reports/memberships-and-packs
 *
 * ⚠️ MIGRADO 2026-06-21: FitTune cambió este reporte. Antes era una página NATIVA
 * (/app/user_partner_memberships) con un botón "Exportar" que armaba un CSV en un
 * Blob client-side (lo capturábamos hookeando URL.createObjectURL). AHORA es un
 * dashboard de Metabase embebido en un iframe — idéntico al reporte de contactos.
 * Por eso este archivo pasó al MISMO camino que `export-clients.ts`: leer el JWT
 * del iframe y pedir el CSV directo a la API de embed de Metabase (sin scrapear
 * el grid).
 *
 * El botón "..."/nube de descarga del reporte pega a:
 *   https://fitune.metabaseapp.com/api/embed/dashboard/{JWT}/dashcard/2740/card/1816/csv?parameters=...&format_rows=true
 * El {JWT} (token corto) viene en el src del iframe y lleva LOCKED el provider
 * (tenant de Force = 23353) y el rango de fecha (param `date`, un RANGO tipo
 * "2025-07-01~2026-06-21"). Leemos el token y hacemos fetch del CSV.
 * IDs confirmados con captura real desde la sesión de Mel (2026-06-21):
 *   dashboard=727, dashcard=2740, card=1816.
 *
 * Columnas del CSV (Download results, headers en español):
 *   Fecha de compra, Comprado por, Contacto, Correo del contacto, Membresía,
 *   Frecuencia, Días de prueba, Auto renovaciones, Renovaciones pagadas,
 *   **Inicio del último ciclo**, **Finalización del último ciclo**, **Estado**,
 *   Cancelado por, **Ganancia**, **Método de pago**, Origen de pago, Origen, …
 * OJO cambios vs el reporte viejo (los maneja `sync-memberships.ts`):
 *   · Estado ahora es "Activo"/"Cancelado" (antes "Activa"/"Cancelada").
 *   · Las fechas vienen en formato largo español ("Miércoles, 17 de Junio de 2026
 *     9:17 AM"), no DD/MM/YYYY.
 *   · Método de pago incluye "Stripe" (= tarjeta) y "Transferencia Bancaria".
 *
 * RANGO DE FECHA: usamos "30 días anteriores". El dropdown filtra por "Fecha de
 * compra"; como las membresías duran máximo 1 mes y cada compra/renovación es una
 * FILA NUEVA (confirmado con Mel 2026-06-21), toda activa se compró en los últimos
 * ~30 días. El sync filtra a Estado=Activo en código. Override: FITUNE_MEMBERSHIPS_RANGE.
 *
 * Por qué Browserbase: admin.fitune.io está tras Cloudflare Turnstile con
 * cf_clearance atado a IP residencial. Browserbase pasa el Cloudflare para leer el
 * token del iframe. (El endpoint de Metabase NO está tras Cloudflare — se
 * autentica solo con el JWT.)
 */

import type { Page, Frame } from "playwright-core";
import { getAuthenticatedContext, FituneSessionExpiredError } from "./browser";
import { assertFituneSessionOnPage } from "./auth";
import { gotoWithRetry } from "./nav";

const BASE = "https://admin.fitune.io/admin";
const REPORT_PATH = "/app/custom-reports/memberships-and-packs";

/**
 * Rango de fecha por defecto = "30 días anteriores".
 * El dropdown filtra por "Fecha de compra". Como las membresías duran máximo 1 mes
 * y cada renovación/compra genera una FILA NUEVA (confirmado con Mel 2026-06-21),
 * toda membresía activa se compró dentro de los últimos ~30 días → 30 días las
 * pesca todas sin arrastrar las ~132 canceladas que el sync descarta igual.
 */
const DEFAULT_RANGE = process.env.FITUNE_MEMBERSHIPS_RANGE ?? "30 días anteriores";

/** Opciones exactas del dropdown de fecha (mismas que el reporte de contactos). */
const KNOWN_RANGES = [
  "Hoy",
  "Ayer",
  "Semana anterior",
  "7 días anteriores",
  "30 días anteriores",
  "Mes anterior",
  "3 meses anteriores",
  "12 meses anteriores",
  "Fechas específicas",
];

export interface MembershipsExportOptions {
  /** Etiqueta exacta del filtro de fecha. Default "12 meses anteriores". */
  range?: string;
}

export class FituneMembershipsExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FituneMembershipsExportError";
  }
}

/** ¿El texto parece el CSV de membresías? (header con columnas conocidas). */
function looksLikeMembershipsCsv(text: string): boolean {
  if (!text || text.length < 20) return false;
  const head = text.slice(0, 800).toLowerCase();
  const hasContacto = head.includes("contacto");
  const hasMoneyish =
    head.includes("ganancia") ||
    head.includes("membres") ||
    head.includes("metodo de pago") ||
    head.includes("método de pago") ||
    head.includes("estado");
  return hasContacto && hasMoneyish;
}

// ─── Selección del filtro de fecha (mismo #toggle-ranges que contactos) ───────

/**
 * Selecciona una opción del filtro "Fecha" por su etiqueta exacta.
 *
 * Devuelve `changed`: true solo si REALMENTE clickeó (el iframe se regenera con un
 * token nuevo). Si el filtro ya estaba en el rango deseado, `changed=false` — el
 * caller NO debe exigir un token "fresco" en ese caso (el actual ya es el bueno),
 * porque el iframe no se regenera y la espera se agotaría en vano.
 */
async function selectDateRange(
  page: Page,
  label: string
): Promise<{ ok: boolean; changed: boolean }> {
  try {
    // El trigger del filtro en FitTune (Vue) es <a id="toggle-ranges">. Está en el
    // documento PRINCIPAL (el grid vive en el iframe de Metabase, el filtro no).
    const toggle = page.locator("#toggle-ranges");

    // FitTune RECUERDA el filtro. Si el trigger ya muestra el rango deseado, no
    // hace falta abrir el dropdown ni clickear nada.
    try {
      const current = (await toggle.first().textContent({ timeout: 4_000 })) ?? "";
      const norm = (s: string) =>
        s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
      if (norm(current).includes(norm(label))) {
        console.log(`[fitune:memberships] filtro de fecha ya estaba en "${label}" (sin tocar)`);
        return { ok: true, changed: false };
      }
    } catch {
      // si no se pudo leer el trigger, seguimos con el flujo normal
    }

    let opened = false;
    try {
      await toggle.first().waitFor({ state: "visible", timeout: 12_000 });
      await toggle.first().click({ timeout: 6_000 });
      opened = true;
      console.log("[fitune:memberships] trigger #toggle-ranges clickeado");
    } catch {
      // Fallback por texto exacto del rango.
      opened = await page.evaluate((ranges: string[]) => {
        const norm = (s: string) =>
          s
            .normalize("NFD")
            .replace(/[̀-ͯ]/g, "")
            .toLowerCase()
            .replace(/\s+/g, " ")
            .trim();
        const set = new Set(ranges.map(norm));
        const cands = Array.from(
          document.querySelectorAll(
            'a, button, [role="button"], [role="combobox"], [aria-haspopup], div, span, input'
          )
        ).filter((el) => {
          const he = el as HTMLElement;
          const tx = he.textContent || "";
          return he.offsetParent !== null && tx.length < 40 && set.has(norm(tx));
        });
        cands.sort((a, b) => a.children.length - b.children.length);
        const el = cands[0] as HTMLElement | undefined;
        if (el) {
          el.click();
          return true;
        }
        return false;
      }, KNOWN_RANGES);
    }

    if (!opened) {
      console.warn("[fitune:memberships] no encontré el trigger del filtro de fecha");
      return { ok: false, changed: false };
    }
    await page.waitForTimeout(700);

    const clicked = await page.evaluate((target: string) => {
      const norm = (s: string) =>
        s
          .normalize("NFD")
          .replace(/[̀-ͯ]/g, "")
          .toLowerCase()
          .replace(/\s+/g, " ")
          .trim();
      const t = norm(target);
      // Matcheo tolerante: además del exacto aceptamos por las 2 primeras palabras
      // del target (ej. "30 dias") para pescar la opción aunque cambie el sufijo.
      const loose = t.split(" ").slice(0, 2).join(" ");
      const matches = (raw: string): boolean => {
        const o = norm(raw);
        if (!o) return false;
        if (o === t) return true;
        if (o === loose) return true;
        if (loose.length >= 4 && o.includes(loose)) return true;
        return false;
      };
      const els = Array.from(
        document.querySelectorAll('[role="option"], [role="menuitem"], li, button, a, div')
      ).filter((el) => {
        const he = el as HTMLElement;
        return (
          he.offsetParent !== null &&
          (he.textContent || "").length < 40 &&
          matches(he.textContent || "")
        );
      });
      els.sort((a, b) => (a.textContent || "").length - (b.textContent || "").length);
      const target_el = els[0] as HTMLElement | undefined;
      if (target_el) {
        target_el.click();
        return true;
      }
      return false;
    }, label);

    if (clicked) {
      console.log(`[fitune:memberships] filtro de fecha → "${label}"`);
      await page.waitForTimeout(1_000);
    } else {
      console.warn(
        `[fitune:memberships] no pude clickear la opción "${label}"; dejo el filtro actual`
      );
      await page.keyboard.press("Escape").catch(() => undefined);
    }
    return { ok: clicked, changed: clicked };
  } catch (e) {
    console.warn("[fitune:memberships] selectDateRange falló (no bloqueante):", String(e));
    return { ok: false, changed: false };
  }
}

// ─── Camino rápido: API de embed de Metabase ──────────────────────────────────
// dashboard/dashcard/card estables (capturados 2026-06-21); overridables por env.
const MB_DASHCARD = process.env.FITUNE_MEMBERSHIPS_DASHCARD ?? "2740";
const MB_CARD = process.env.FITUNE_MEMBERSHIPS_CARD ?? "1816";
// Query `parameters` = los filtros del dashboard (todos null). Las llaves son los
// slugs de Metabase con los acentos %-encodeados (membres%C3%ADa = "membresía",
// m%C3%A9todo_de_pago = "método de pago"). El objeto se URL-encodea una vez para
// viajar en el query string. Confirmado con request real (2026-06-21).
const MB_PARAMS = encodeURIComponent(
  '{"correo_del_contacto":null,"membres%C3%ADa":null,"m%C3%A9todo_de_pago":null,"estado":null}'
);

/** Lee el param de fecha del payload del JWT de embed (solo para logging/diag). */
function jwtDateParam(token: string): string | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const json = JSON.parse(
      Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
    );
    return json?.params?.date ?? json?.params?.date_picker ?? null;
  } catch {
    return null;
  }
}

/**
 * Intenta bajar el CSV de membresías por la API de embed de Metabase.
 * Devuelve el CSV (texto) o null si no se pudo.
 *
 * `avoidToken` = el token que había ANTES de cambiar el rango; esperamos a uno
 * DISTINTO (= el iframe ya se regeneró con el rango nuevo). Si el filtro no
 * cambió, avoidToken=null y usamos el token actual sin esperar.
 */
async function fetchMembershipsCsvViaMetabaseApi(
  page: Page,
  avoidToken: string | null
): Promise<string | null> {
  let token: string | null = null;
  let mbFrame: Frame | null = null;
  let lastToken: string | null = null;
  let lastFrame: Frame | null = null;

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !token) {
    for (const f of page.frames()) {
      const m = f.url().match(/metabaseapp\.com\/embed\/dashboard\/([^/?#]+)/);
      if (m) {
        lastToken = m[1];
        lastFrame = f;
        const fresh = !avoidToken || m[1] !== avoidToken;
        if (fresh) {
          token = m[1];
          mbFrame = f;
        }
        break;
      }
    }
    if (!token) await page.waitForTimeout(1_000);
  }
  // Si nunca apareció un token "fresco" pero sí hubo iframe, usar el último (best
  // effort; el sync es upsert no-destructivo).
  if (!token && lastToken && lastFrame) {
    console.warn(
      `[fitune:memberships] token fresco no apareció; uso el último (date=${jwtDateParam(lastToken)})`
    );
    token = lastToken;
    mbFrame = lastFrame;
  }
  if (!token || !mbFrame) {
    console.warn("[fitune:memberships] no encontré el token del iframe de Metabase");
    return null;
  }
  console.log(`[fitune:memberships] token de Metabase OK (date=${jwtDateParam(token)})`);

  const csvUrl =
    `https://fitune.metabaseapp.com/api/embed/dashboard/${token}` +
    `/dashcard/${MB_DASHCARD}/card/${MB_CARD}/csv` +
    `?parameters=${MB_PARAMS}&format_rows=true&pivot_results=false`;

  console.log("[fitune:memberships] pidiendo CSV directo a Metabase embed API...");
  // Fetch DESDE el frame (same-origin metabaseapp.com → sin CORS). El embed
  // autentica por el JWT en la URL, no por cookies (credentials: omit).
  const res = await mbFrame
    .evaluate(async (url: string) => {
      try {
        const r = await fetch(url, { credentials: "omit" });
        const text = await r.text();
        return { ok: r.ok, status: r.status, text };
      } catch (e) {
        return { ok: false, status: -1, text: String(e) };
      }
    }, csvUrl)
    .catch(() => null);

  if (!res || !res.ok) {
    console.warn(
      `[fitune:memberships] CSV API falló (status=${res?.status ?? "?"}).`
    );
    return null;
  }
  if (!looksLikeMembershipsCsv(res.text)) {
    console.warn("[fitune:memberships] respuesta API no parece CSV de membresías.");
    return null;
  }
  console.log(
    `[fitune:memberships] CSV recibido de Metabase API (${res.text.length} chars)`
  );
  return res.text;
}

/** Diag rico del estado de la página (para saber dónde quedamos si falla). */
async function richDiag(page: Page): Promise<string> {
  try {
    const main = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      bodyText: (document.body?.innerText || "").slice(0, 600),
      iframes: Array.from(document.querySelectorAll("iframe")).map((f) =>
        (f as HTMLIFrameElement).getAttribute("src")
      ),
    }));
    const frames = page.frames().map((f) => f.url());
    return JSON.stringify({ ...main, frameUrls: frames });
  } catch (e) {
    return `richDiag falló: ${String(e)}`;
  }
}

/**
 * Devuelve un CSV con las membresías del reporte para el rango pedido.
 * Camino: API de embed de Metabase. El reporte es un dashboard de Metabase
 * embebido (igual que contactos), así que NO scrapeamos el grid.
 */
export async function fetchMembershipsCsvFromFitune(
  opts: MembershipsExportOptions = {}
): Promise<string> {
  const range = opts.range ?? DEFAULT_RANGE;
  let browser:
    | Awaited<ReturnType<typeof getAuthenticatedContext>>["browser"]
    | null = null;
  try {
    const ctx = await getAuthenticatedContext();
    browser = ctx.browser;
    const page = await ctx.context.newPage();

    console.log(
      `[fitune:memberships] Navegando directo a ${REPORT_PATH} (rango="${range}")...`
    );
    // Reintento si el SPA redirige a su página default (browser frío).
    await gotoWithRetry(page, `${BASE}${REPORT_PATH}`, REPORT_PATH, {
      label: "fitune:memberships",
    });
    await assertFituneSessionOnPage(page);
    console.log("[fitune:memberships] URL:", page.url());

    await page
      .getByText("Membresías y packs", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 30_000 })
      .catch(() =>
        console.warn("[fitune:memberships] título del reporte no apareció en 30s")
      );
    // NO esperamos networkidle: el iframe de Metabase mantiene la red ocupada.
    await page.waitForTimeout(1_500);

    // Token del iframe ANTES de cambiar el rango — para esperar a que se regenere.
    const tokenBefore = await page
      .evaluate(() => {
        for (const f of Array.from(document.querySelectorAll("iframe"))) {
          const src = (f as HTMLIFrameElement).src || "";
          const m = src.match(/metabaseapp\.com\/embed\/dashboard\/([^/?#]+)/);
          if (m) return m[1];
        }
        return null;
      })
      .catch(() => null);

    // Seleccionar el rango (el filtro #toggle-ranges está en el shell de FitTune).
    const rangeSel = await selectDateRange(page, range);

    // Pequeño settle para que el iframe se regenere con el JWT del rango elegido.
    await page.waitForTimeout(2_000);
    // Solo exigir token fresco si de verdad cambiamos el filtro.
    const avoidToken = rangeSel.changed ? tokenBefore : null;

    const apiCsv = await fetchMembershipsCsvViaMetabaseApi(page, avoidToken).catch(
      (e) => {
        console.warn("[fitune:memberships] API de Metabase tiró excepción:", String(e));
        return null;
      }
    );
    if (apiCsv) return apiCsv;

    // Sin CSV → diag rico (el reporte es Metabase embebido; si la API no responde
    // probablemente el iframe no cargó / la sesión cambió).
    const diag = await richDiag(page);
    throw new FituneMembershipsExportError(
      "No pude obtener el CSV de membresías por la API de embed de Metabase. " +
        `diag=${diag}. Revisar logs [fitune:memberships]: posible token de iframe ` +
        "no disponible (Cloudflare/sesión) o cambio de dashcard/card " +
        `(actuales: dashcard=${MB_DASHCARD}, card=${MB_CARD}).`
    );
  } catch (err) {
    if (err instanceof FituneSessionExpiredError) throw err;
    if (err instanceof FituneMembershipsExportError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new FituneMembershipsExportError(
      `Error leyendo membresías de FitTune: ${msg}`
    );
  } finally {
    if (browser) await browser.close();
  }
}
