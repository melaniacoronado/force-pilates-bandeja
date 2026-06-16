/**
 * export-reservations.ts
 * Baja el reporte "Reservas de clases" de FitTune
 *   Analítica → Reportes → "Reservas de clases"
 *   URL: https://admin.fitune.io/admin/app/bookings
 *
 * Igual que contactos, es un dashboard de Metabase embebido (el popup de
 * descarga dice "like in Metabase"). Camino principal: API de embed de Metabase
 * (leer el JWT del iframe → fetch del CSV), sin scrapear el grid.
 *
 * DIFERENCIA con contactos: la agenda necesita ver el FUTURO (próximos N días)
 * Y el historial (PAST_RANGE_DAYS hacia atrás para "Reservas pasadas"). El filtro
 * "Fecha de la clase" solo tiene presets hacia atrás (Hoy, Ayer, …), así que para
 * un rango pasado→futuro hay que usar "Fechas específicas" y manejar el
 * date-picker custom (clic día inicio → día fin → Aplicar). El rango va LOCKED
 * dentro del JWT de Metabase (igual que el date_picker de contactos), por eso no
 * basta con cambiar el query — hay que regenerar el iframe vía el picker.
 *
 * Estrategia de robustez (1ª corrida descubre lo que falte):
 *  - dashcard/card/params de Metabase: se DESCUBREN interceptando el request de
 *    render del iframe (…/dashcard/{D}/card/{C}/query?parameters=…). Override por
 *    env FITUNE_BOOKINGS_DASHCARD / _CARD / _PARAMS.
 *  - Si el date-picker custom falla, caemos a "Hoy" (al menos sincroniza hoy) y
 *    el log trae diag del picker para iterar.
 */

import type { Page, Frame } from "playwright-core";
import { getAuthenticatedContext, FituneSessionExpiredError } from "./browser";
import { assertFituneSessionOnPage } from "./auth";
import { gotoWithRetry } from "./nav";
import { getMexicoToday } from "@/lib/dates";

const BASE = "https://admin.fitune.io/admin";
const REPORT_PATH = "/app/bookings";

/** Cuántos días hacia adelante trae el sync (incluye hoy). Override por env. */
const RANGE_DAYS = Number.parseInt(process.env.FITUNE_BOOKINGS_RANGE_DAYS ?? "14", 10);
/** Cuántos días hacia ATRÁS trae el sync (historial de /agenda). Debe cubrir el
 *  PAST_DAYS de la página de agenda (hoy 45). Override por env. */
const PAST_RANGE_DAYS = Number.parseInt(process.env.FITUNE_BOOKINGS_PAST_DAYS ?? "45", 10);

// IDs de Metabase del reporte de reservas (capturados del request real de Mel,
// 2026-06-10). dashcard=401, card=378, dashboard=75, provider=23353. Estables;
// override por env si FitTune los cambia. El interceptor de red queda como backup.
const ENV_DASHCARD = process.env.FITUNE_BOOKINGS_DASHCARD || "401";
const ENV_CARD = process.env.FITUNE_BOOKINGS_CARD || "378";
// Los 11 filtros del reporte (todos null), copiados tal cual del request real
// (doble-encodeados, así viajan en la URL).
const ENV_PARAMS =
  process.env.FITUNE_BOOKINGS_PARAMS ||
  "%7B%22clase%22%3Anull%2C%22ubicaci%25C3%25B3n%22%3Anull%2C%22entrenador%22%3Anull%2C%22contacto%22%3Anull%2C%22or%25C3%25ADgen_de_reserva%22%3Anull%2C%22id_de_reserva%22%3Anull%2C%22estado%22%3Anull%2C%22asistencia%22%3Anull%2C%22cancelaci%25C3%25B3n_tard%25C3%25ADa%22%3Anull%2C%22or%25C3%25ADgen_de_cancelaci%25C3%25B3n%22%3Anull%2C%22pagado_con%22%3Anull%7D";

export class FituneExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FituneExportError";
  }
}

const SPANISH_MONTH_NAMES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

/** Suma days a un ISO YYYY-MM-DD usando aritmética de calendario local (sin TZ). */
function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(
    dt.getDate()
  ).padStart(2, "0")}`;
}

/**
 * Decodifica el rango de fecha del JWT de embed (sin verificar firma).
 * El reporte de reservas usa `params.date` ("YYYY-MM-DD~YYYY-MM-DD"); contactos
 * usaba `date_picker`. Aceptamos ambos por compatibilidad.
 */
function jwtDatePicker(token: string): string | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const json = JSON.parse(
      Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
        "utf8"
      )
    );
    return json?.params?.date ?? json?.params?.date_picker ?? null;
  } catch {
    return null;
  }
}

/** Lee el token del iframe de Metabase que esté presente en la página. */
function readIframeToken(page: Page): Promise<string | null> {
  return page
    .evaluate(() => {
      for (const f of Array.from(document.querySelectorAll("iframe"))) {
        const src = (f as HTMLIFrameElement).src || "";
        const m = src.match(/metabaseapp\.com\/embed\/dashboard\/([^/?#]+)/);
        if (m) return m[1];
      }
      return null;
    })
    .catch(() => null);
}

interface MetabaseIds {
  dashcard: string;
  card: string;
  params: string; // string ya url-encodeado para el query `parameters=`
}

/**
 * Abre el filtro "Fecha de la clase" y selecciona un rango específico
 * (startISO..endISO) vía flatpickr. Devuelve true si aplicó el rango.
 *
 * El picker es flatpickr (clases estables, confirmado por el DOM real de Mel).
 * Cada día es `.flatpickr-day[aria-label="Junio 10, 2026"]` → clickeamos por
 * aria-label EXACTO (sin adivinar posiciones ni leer el header). Navegación de
 * mes con `.flatpickr-next-month`. Botón "Aplicar" en `.v-date-footer`.
 */
function flatpickrAria(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const month = SPANISH_MONTH_NAMES[m - 1];
  const Month = month.charAt(0).toUpperCase() + month.slice(1);
  return `${Month} ${d}, ${y}`; // ej "Junio 10, 2026"
}

/**
 * Lee el mes/año que flatpickr muestra ahora mismo. Soporta el dropdown de mes
 * (`select.flatpickr-monthDropdown-months`) y el span `.cur-month`. Devuelve el
 * mes 1-based; null si no se pudo leer (el caller cae a navegación a ciegas).
 */
async function readShownMonth(page: Page): Promise<{ y: number; m: number } | null> {
  return page
    .evaluate((monthNames: string[]) => {
      const cal = document.querySelector(".flatpickr-calendar");
      if (!cal) return null;
      const yEl = cal.querySelector("input.cur-year") as HTMLInputElement | null;
      const y = yEl ? parseInt(yEl.value, 10) : NaN;
      let m = NaN;
      const sel = cal.querySelector(
        "select.flatpickr-monthDropdown-months"
      ) as HTMLSelectElement | null;
      if (sel && sel.value !== "") m = parseInt(sel.value, 10) + 1;
      else if (sel) m = sel.selectedIndex + 1;
      else {
        const span = cal.querySelector(".cur-month");
        const t = (span?.textContent || "")
          .normalize("NFD")
          .replace(/[̀-ͯ]/g, "")
          .toLowerCase()
          .trim();
        const idx = monthNames.indexOf(t);
        if (idx >= 0) m = idx + 1;
      }
      if (!Number.isFinite(y) || !Number.isFinite(m)) return null;
      return { y, m };
    }, SPANISH_MONTH_NAMES)
    .catch(() => null);
}

/**
 * Clickea un día en flatpickr navegando en la dirección correcta (prev/next)
 * según el mes mostrado vs el objetivo. Soporta fechas pasadas Y futuras
 * (la versión vieja solo iba hacia adelante y no alcanzaba el historial).
 * Primero intenta clickear el día visible (cubre el modo de 2 meses); si no
 * está, navega por el delta de meses. Excluye las celdas de relleno de meses
 * vecinos (`prevMonthDay`/`nextMonthDay`) para no clickear un duplicado.
 */
async function clickFlatpickrDay(
  page: Page,
  iso: string,
  label: string
): Promise<boolean> {
  const aria = flatpickrAria(iso);
  const [ty, tm] = iso.split("-").map(Number);
  for (let i = 0; i < 14; i++) {
    const day = page.locator(
      `.flatpickr-day[aria-label="${aria}"]:not(.flatpickr-disabled):not(.prevMonthDay):not(.nextMonthDay)`
    );
    if (await day.first().isVisible().catch(() => false)) {
      await day.first().click({ timeout: 4_000 });
      return true;
    }
    const shown = await readShownMonth(page);
    const dir =
      shown && (ty - shown.y) * 12 + (tm - shown.m) < 0
        ? ".flatpickr-prev-month"
        : ".flatpickr-next-month";
    await page.locator(dir).first().click({ timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout(350);
  }
  console.warn(`[fitune:reservations] no encontré el día (${label}) aria="${aria}"`);
  return false;
}

async function selectSpecificRange(
  page: Page,
  startISO: string,
  endISO: string
): Promise<boolean> {
  try {
    // 1. Abrir el dropdown del filtro de fecha.
    const toggle = page.locator("#toggle-ranges");
    try {
      await toggle.first().waitFor({ state: "visible", timeout: 15_000 });
      await toggle.first().click({ timeout: 6_000 });
    } catch {
      // Fallback: clickear el trigger que muestra el rango actual.
      await page.evaluate(() => {
        const cands = Array.from(
          document.querySelectorAll('a, button, [role="button"], [aria-haspopup]')
        ).filter((el) => {
          const he = el as HTMLElement;
          return he.offsetParent !== null && (he.textContent || "").length < 30;
        });
        const hit = cands.find((el) =>
          /hoy|jun|ene|feb|mar|abr|may|jul|ago|sep|oct|nov|dic|\d/i.test(el.textContent || "")
        );
        (hit as HTMLElement | undefined)?.click();
      });
    }
    await page.waitForTimeout(700);

    // 2. Click la opción "Fechas específicas" (último item del dropdown). Es un
    //    <div class="dropwdown-item ...">  (typo de FitTune) con click handler de
    //    Vue. Click REAL de Playwright (más confiable que evaluate para Vue).
    const cal = page.locator(".flatpickr-calendar");
    if (!(await cal.first().isVisible().catch(() => false))) {
      const opcion = page
        .locator(".dropwdown-item, .dropdown-slot")
        .filter({ hasText: "Fechas específicas" });
      try {
        await opcion.first().waitFor({ state: "visible", timeout: 6_000 });
        await opcion.first().click({ timeout: 4_000 });
      } catch {
        // El dropdown pudo cerrarse/no abrir: reabrir y reintentar.
        console.warn("[fitune:reservations] reintentando abrir 'Fechas específicas'");
        await toggle.first().click({ timeout: 4_000 }).catch(() => undefined);
        await page.waitForTimeout(700);
        await opcion.first().click({ timeout: 4_000 }).catch(() => undefined);
      }
      await page.waitForTimeout(900);
    }
    await cal.first().waitFor({ state: "visible", timeout: 12_000 });
    console.log("[fitune:reservations] flatpickr visible");

    // 3. Clickear día inicio (puede ser pasado) y fin (futuro) por aria-label
    //    exacto, navegando prev/next según el mes mostrado.
    const targets: ReadonlyArray<readonly [string, string]> = [
      [startISO, "inicio"],
      [endISO, "fin"],
    ];
    for (const [iso, label] of targets) {
      const ok = await clickFlatpickrDay(page, iso, label);
      if (!ok) return false;
      await page.waitForTimeout(300);
    }

    // 4. Click "Aplicar" (botón azul del footer del picker).
    const applied = await page.evaluate(() => {
      const n = (s: string) =>
        s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
      const btns = Array.from(
        document.querySelectorAll(".v-date-footer button, button.bg-dodger-blue, button")
      ).filter((b) => (b as HTMLElement).offsetParent !== null);
      const apply = btns.find((b) => n(b.textContent || "") === "aplicar");
      if (apply) {
        (apply as HTMLElement).click();
        return true;
      }
      return false;
    });
    if (!applied) {
      console.warn("[fitune:reservations] no encontré el botón Aplicar del picker");
      return false;
    }
    console.log(`[fitune:reservations] rango aplicado vía flatpickr: ${startISO} -> ${endISO}`);
    await page.waitForTimeout(1_200);
    return true;
  } catch (e) {
    console.warn("[fitune:reservations] selectSpecificRange (flatpickr) falló:", String(e));
    return false;
  }
}

/** Selecciona el preset "Hoy" (fallback si el rango custom no jala). */
async function selectTodayPreset(page: Page): Promise<void> {
  try {
    const toggle = page.locator("#toggle-ranges");
    await toggle.first().click({ timeout: 6_000 }).catch(() => undefined);
    await page.waitForTimeout(600);
    await page.evaluate(() => {
      const n = (s: string) =>
        s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
      const els = Array.from(document.querySelectorAll('[role="option"], li, button, a, div'))
        .filter((el) => (el as HTMLElement).offsetParent !== null && n(el.textContent || "") === "hoy" && (el.textContent || "").length < 20);
      const el = els[els.length - 1] as HTMLElement | undefined;
      el?.click();
    });
    await page.waitForTimeout(1_000);
  } catch {
    /* noop */
  }
}

/**
 * Pide el CSV a la API de embed de Metabase usando un token fresco del iframe.
 * `ids` = dashcard/card/params (descubiertos o por env). `avoidToken` = el token
 * que había antes de cambiar el rango (para esperar a que se regenere).
 * `expectDp` = fragmento esperado del date_picker (ej startISO) o "" si no se valida.
 */
async function fetchCsvViaMetabaseApi(
  page: Page,
  ids: MetabaseIds,
  avoidToken: string | null,
  expectDp: string
): Promise<string | null> {
  let token: string | null = null;
  let mbFrame: Frame | null = null;
  let lastToken: string | null = null;
  let lastFrame: Frame | null = null;

  // FitTune/Metabase corre la fecha del picker ±1 día (la interpreta en UTC),
  // así que el dp del JWT NO coincide exacto con lo pedido (ej. pedimos
  // 2026-05-02 y el token trae 2026-05-01). Validamos el INICIO del rango con
  // tolerancia de ±1 día en vez de igualdad exacta — antes la igualdad exacta
  // nunca pasaba, así que cada sync esperaba 15s y caía al fallback (con el
  // riesgo de tomar un token de rango viejo si la sesión iba lenta).
  const expectStarts = expectDp
    ? new Set([expectDp, addDaysISO(expectDp, -1), addDaysISO(expectDp, 1)])
    : null;

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !token) {
    for (const f of page.frames()) {
      const m = f.url().match(/metabaseapp\.com\/embed\/dashboard\/([^/?#]+)/);
      if (m) {
        lastToken = m[1];
        lastFrame = f;
        const dp = jwtDatePicker(m[1]);
        const dpStart = dp ? dp.split("~")[0] : null;
        const dpOk = !expectStarts || (dpStart != null && expectStarts.has(dpStart));
        const fresh = !avoidToken || m[1] !== avoidToken;
        if (dpOk && fresh) {
          token = m[1];
          mbFrame = f;
        }
        break;
      }
    }
    if (!token) await page.waitForTimeout(1_000);
  }
  if (!token && lastToken && lastFrame) {
    console.warn(
      `[fitune:reservations] token fresco no apareció; uso el último (dp=${jwtDatePicker(lastToken)})`
    );
    token = lastToken;
    mbFrame = lastFrame;
  }
  if (!token || !mbFrame) {
    console.warn("[fitune:reservations] no encontré el token del iframe de Metabase");
    return null;
  }

  const csvUrl =
    `https://fitune.metabaseapp.com/api/embed/dashboard/${token}` +
    `/dashcard/${ids.dashcard}/card/${ids.card}/csv` +
    `?parameters=${ids.params}&format_rows=true&pivot_results=false`;

  console.log(
    `[fitune:reservations] pidiendo CSV a Metabase API (dashcard=${ids.dashcard} card=${ids.card})...`
  );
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
    console.warn(`[fitune:reservations] CSV API falló (status=${res?.status ?? "?"}).`);
    return null;
  }
  const head = res.text.slice(0, 600).toLowerCase();
  if (!/reserva|clase|contacto|correo/.test(head)) {
    console.warn("[fitune:reservations] respuesta API no parece CSV de reservas.");
    console.warn("[fitune:reservations] primeros chars:", res.text.slice(0, 200));
    return null;
  }
  console.log(`[fitune:reservations] CSV recibido de Metabase API (${res.text.length} chars)`);
  return res.text;
}

/**
 * Devuelve el CSV de reservas para los próximos RANGE_DAYS días.
 * Camino: API de embed de Metabase con rango futuro vía date-picker custom.
 */
export async function fetchReservationsCsvFromFitune(): Promise<string> {
  let browser:
    | Awaited<ReturnType<typeof getAuthenticatedContext>>["browser"]
    | null = null;

  // Descubrimiento de dashcard/card/params interceptando el request de render.
  let discovered: MetabaseIds | null =
    ENV_DASHCARD && ENV_CARD
      ? { dashcard: ENV_DASHCARD, card: ENV_CARD, params: ENV_PARAMS || "%7B%7D" }
      : null;

  try {
    const ctx = await getAuthenticatedContext();
    browser = ctx.browser;
    const page = await ctx.context.newPage();

    // Interceptar el request de render del dashcard de Metabase para descubrir
    // dashcard/card/params (si no vienen por env). Tanto …/query como …/csv sirven.
    page.on("request", (req) => {
      if (discovered) return;
      const u = req.url();
      const m = u.match(
        /metabaseapp\.com\/api\/embed\/dashboard\/[^/]+\/dashcard\/(\d+)\/card\/(\d+)\/(?:query|csv)/
      );
      if (m) {
        const pm = u.match(/[?&]parameters=([^&]+)/);
        discovered = {
          dashcard: m[1],
          card: m[2],
          params: pm ? pm[1] : "%7B%7D",
        };
        console.log(
          `[fitune:reservations] IDs descubiertos: dashcard=${m[1]} card=${m[2]} params=${(pm ? pm[1] : "{}").slice(0, 80)}`
        );
      }
    });

    console.log(`[fitune:reservations] Navegando directo a ${REPORT_PATH}...`);
    // Reintento si el SPA redirige a su página default (browser frío en Steel).
    await gotoWithRetry(page, `${BASE}${REPORT_PATH}`, REPORT_PATH, {
      label: "fitune:reservations",
    });
    await assertFituneSessionOnPage(page);
    console.log("[fitune:reservations] URL:", page.url());

    await page
      .getByText("Reservas de clases", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 30_000 })
      .catch(() => console.warn("[fitune:reservations] heading del reporte no apareció en 30s"));
    await page.waitForTimeout(1_500);

    const tokenBefore = await readIframeToken(page);

    // Rango: hoy − PAST_RANGE_DAYS (historial) → hoy + (RANGE_DAYS − 1) (futuro).
    // Cubre tanto la agenda futura como las "Reservas pasadas" de /agenda.
    const todayISO = getMexicoToday();
    const startISO = addDaysISO(todayISO, -Math.max(0, PAST_RANGE_DAYS));
    const endISO = addDaysISO(todayISO, Math.max(0, RANGE_DAYS - 1));

    const rangeOk = await selectSpecificRange(page, startISO, endISO);
    if (!rangeOk) {
      console.warn("[fitune:reservations] rango custom falló; caigo a preset 'Hoy'.");
      await selectTodayPreset(page);
    }

    // Settle para que el iframe se regenere con el JWT del rango elegido.
    await page.waitForTimeout(2_500);

    // Si aún no descubrimos los IDs (el render pudo no dispararse), esperar un poco
    // a que el iframe haga su request.
    {
      const dl = Date.now() + 8_000;
      while (Date.now() < dl && !discovered) await page.waitForTimeout(1_000);
    }
    if (!discovered) {
      throw new FituneExportError(
        "No descubrí dashcard/card de Metabase para reservas. Setear " +
          "FITUNE_BOOKINGS_DASHCARD / FITUNE_BOOKINGS_CARD (y _PARAMS) por env."
      );
    }

    const expectDp = rangeOk ? startISO : "";
    const csv = await fetchCsvViaMetabaseApi(page, discovered, tokenBefore, expectDp).catch(
      (e) => {
        console.warn("[fitune:reservations] API de Metabase tiró excepción:", String(e));
        return null;
      }
    );
    if (csv) return csv;

    throw new FituneExportError(
      "No pude bajar el CSV de reservas por la API de Metabase. Revisar logs/diag " +
        "(IDs descubiertos, token del iframe, rango aplicado)."
    );
  } catch (err) {
    if (err instanceof FituneSessionExpiredError) throw err;
    if (err instanceof FituneExportError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new FituneExportError(`Error leyendo reservas de FitTune: ${msg}`);
  } finally {
    if (browser) await browser.close();
  }
}
