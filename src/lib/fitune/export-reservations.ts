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
 * DIFERENCIA con contactos: la agenda necesita ver el FUTURO (próximos N días).
 * El filtro "Fecha de la clase" solo tiene presets hacia atrás (Hoy, Ayer, …),
 * así que para un rango futuro hay que usar "Fechas específicas" y manejar el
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
import { getMexicoToday } from "@/lib/dates";

const BASE = "https://admin.fitune.io/admin";
const REPORT_PATH = "/app/bookings";

/** Cuántos días hacia adelante trae el sync (incluye hoy). Override por env. */
const RANGE_DAYS = Number.parseInt(process.env.FITUNE_BOOKINGS_RANGE_DAYS ?? "7", 10);

/** Override de IDs de Metabase si el descubrimiento por red falla. */
const ENV_DASHCARD = process.env.FITUNE_BOOKINGS_DASHCARD || "";
const ENV_CARD = process.env.FITUNE_BOOKINGS_CARD || "";
const ENV_PARAMS = process.env.FITUNE_BOOKINGS_PARAMS || "";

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

/** Decodifica `params.date_picker` del JWT de embed (sin verificar firma). */
function jwtDatePicker(token: string): string | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const json = JSON.parse(
      Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
        "utf8"
      )
    );
    return json?.params?.date_picker ?? null;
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
 * (startISO..endISO) vía el date-picker custom ("Fechas específicas").
 * Best-effort: devuelve true si cree que aplicó el rango.
 *
 * El DOM exacto del picker no está confirmado — se maneja por heurísticas y se
 * loguea diag. Si falla, el caller cae a "Hoy".
 */
async function selectSpecificRange(
  page: Page,
  startISO: string,
  endISO: string
): Promise<boolean> {
  const norm = (s: string) =>
    s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

  try {
    // 1. Abrir el dropdown del filtro de fecha (mismo trigger que contactos).
    let opened = false;
    const toggle = page.locator("#toggle-ranges");
    try {
      await toggle.first().waitFor({ state: "visible", timeout: 15_000 });
      await toggle.first().click({ timeout: 6_000 });
      opened = true;
    } catch {
      opened = await page.evaluate(() => {
        const cands = Array.from(
          document.querySelectorAll('a, button, [role="button"], [aria-haspopup]')
        ).filter((el) => {
          const he = el as HTMLElement;
          return he.offsetParent !== null && (he.textContent || "").length < 30;
        });
        // El trigger suele mostrar el rango actual ("Hoy"). Click al primero plausible.
        const hit = cands.find((el) => /hoy|jun|ene|feb|mar|abr|may|jul|ago|sep|oct|nov|dic|\d/i.test(el.textContent || ""));
        if (hit) { (hit as HTMLElement).click(); return true; }
        return false;
      });
    }
    if (!opened) {
      console.warn("[fitune:reservations] no abrí el filtro de fecha");
      return false;
    }
    await page.waitForTimeout(700);

    // 2. Click "Fechas específicas".
    const clickedSpecific = await page.evaluate((target: string) => {
      const n = (s: string) =>
        s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
      const t = n(target);
      const els = Array.from(
        document.querySelectorAll('[role="option"], [role="menuitem"], li, button, a, div, span')
      ).filter((el) => {
        const he = el as HTMLElement;
        return he.offsetParent !== null && n(he.textContent || "") === t && (he.textContent || "").length < 40;
      });
      const el = els[els.length - 1] as HTMLElement | undefined;
      if (el) { el.click(); return true; }
      return false;
    }, "Fechas especificas");
    if (!clickedSpecific) {
      console.warn("[fitune:reservations] no encontré la opción 'Fechas específicas'");
      // En algunos pickers el calendario ya está visible sin elegir "específicas".
    }
    await page.waitForTimeout(900);

    // 3. Para cada extremo (inicio, fin): navegar el header al mes/año y clickear el día.
    const targets = [
      { iso: startISO, label: "inicio" },
      { iso: endISO, label: "fin" },
    ];
    for (const { iso, label } of targets) {
      const [y, m, d] = iso.split("-").map(Number);
      const wantMonth = SPANISH_MONTH_NAMES[m - 1];
      const wantHeader = `${wantMonth} ${y}`;

      // Navegar el header hasta el mes objetivo (máx 18 clics de flecha).
      let navOk = false;
      for (let i = 0; i < 18; i++) {
        const state = await page.evaluate((want: string) => {
          const n = (s: string) =>
            s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
          // El header del calendario: un elemento visible cuyo texto sea "<mes> <año>".
          const all = Array.from(document.querySelectorAll("*")) as HTMLElement[];
          const headers = all.filter((el) => {
            if (el.offsetParent === null) return false;
            const tx = n(el.textContent || "");
            return /^[a-z]+ \d{4}$/.test(tx) && el.children.length <= 3;
          });
          const cur = headers.length ? n(headers[0].textContent || "") : "";
          return { cur, match: cur === n(want), found: headers.length > 0 };
        }, wantHeader);

        if (!state.found) {
          console.warn(`[fitune:reservations] header del calendario no visible (${label})`);
          break;
        }
        if (state.match) { navOk = true; break; }

        // Decidir dirección: comparar el mes actual contra el objetivo.
        const dir = await page.evaluate(
          (args: { want: string }) => {
            const n = (s: string) =>
              s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
            const MONTHS = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
            const parse = (tx: string) => {
              const mm = n(tx).match(/^([a-z]+) (\d{4})$/);
              if (!mm) return null;
              const mi = MONTHS.indexOf(mm[1]);
              return mi < 0 ? null : { idx: Number(mm[2]) * 12 + mi };
            };
            const all = Array.from(document.querySelectorAll("*")) as HTMLElement[];
            const headers = all.filter((el) => el.offsetParent !== null && /^[a-z]+ \d{4}$/.test(n(el.textContent || "")) && el.children.length <= 3);
            const cur = headers.length ? parse(headers[0].textContent || "") : null;
            const tgt = parse(args.want);
            if (!cur || !tgt) return 0;
            return tgt.idx > cur.idx ? 1 : tgt.idx < cur.idx ? -1 : 0;
          },
          { want: wantHeader }
        );

        // Click flecha siguiente/anterior. Buscamos botones de nav cerca del header.
        const clickedArrow = await page.evaluate((forward: number) => {
          const btns = Array.from(
            document.querySelectorAll('button, a, [role="button"], svg, [class*="arrow"], [class*="chevron"]')
          ).filter((el) => (el as HTMLElement).offsetParent !== null);
          // Heurística: los dos controles de nav suelen estar a los extremos de la
          // fila del header. Tomamos candidatos pequeños sin texto largo.
          const small = btns.filter((el) => ((el.textContent || "").trim().length <= 2));
          if (small.length < 2) return false;
          // Asumir orden DOM: [prev, ..., next]. forward>0 → último; else primero.
          const el = (forward >= 0 ? small[small.length - 1] : small[0]) as HTMLElement;
          (el.closest("button, a, [role='button']") as HTMLElement ?? el).click();
          return true;
        }, dir);
        if (!clickedArrow) {
          console.warn(`[fitune:reservations] no pude clickear flecha de nav (${label})`);
          break;
        }
        await page.waitForTimeout(350);
      }
      if (!navOk) {
        console.warn(`[fitune:reservations] no llegué al mes objetivo para ${label} (${wantHeader})`);
        return false;
      }

      // Click el día `d` (current-month, no los grises de mes adyacente).
      const clickedDay = await page.evaluate((day: number) => {
        const isMuted = (el: HTMLElement) => {
          const cls = (el.className && typeof el.className === "string" ? el.className : "").toLowerCase();
          if (/(muted|outside|disabled|gray|grey|adjacent|other-month|inactive)/.test(cls)) return true;
          if (el.getAttribute("aria-disabled") === "true" || (el as HTMLButtonElement).disabled) return true;
          const col = getComputedStyle(el).color;
          // gris claro ~ rgb(>180,>180,>180)
          const mm = col.match(/rgba?\((\d+), ?(\d+), ?(\d+)/);
          if (mm && Number(mm[1]) > 175 && Number(mm[2]) > 175 && Number(mm[3]) > 175) return true;
          return false;
        };
        const cells = Array.from(
          document.querySelectorAll('button, [role="gridcell"], td, [role="button"], div, span')
        ).filter((el) => {
          const he = el as HTMLElement;
          return he.offsetParent !== null && (he.textContent || "").trim() === String(day) && he.children.length === 0;
        }) as HTMLElement[];
        // Preferir celdas NO muted.
        const active = cells.filter((c) => !isMuted(c));
        const target = (active[0] ?? cells[0]) as HTMLElement | undefined;
        if (!target) return false;
        (target.closest('button, [role="gridcell"], td, [role="button"]') as HTMLElement ?? target).click();
        return true;
      }, d);
      if (!clickedDay) {
        console.warn(`[fitune:reservations] no encontré el día ${d} (${label})`);
        return false;
      }
      await page.waitForTimeout(400);
    }

    // 4. Click "Aplicar".
    const applied = await page.evaluate(() => {
      const n = (s: string) =>
        s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
      const btns = Array.from(document.querySelectorAll("button, a, [role='button']")).filter(
        (el) => (el as HTMLElement).offsetParent !== null
      );
      const apply = btns.find((el) => ["aplicar", "apply", "aceptar", "ok"].includes(n(el.textContent || "")));
      if (apply) { (apply as HTMLElement).click(); return true; }
      return false;
    });
    if (!applied) {
      console.warn("[fitune:reservations] no encontré el botón Aplicar del picker");
      return false;
    }
    console.log(`[fitune:reservations] rango específico aplicado: ${startISO} → ${endISO}`);
    await page.waitForTimeout(1_200);
    return true;
  } catch (e) {
    console.warn("[fitune:reservations] selectSpecificRange falló:", String(e));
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
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !token) {
    for (const f of page.frames()) {
      const m = f.url().match(/metabaseapp\.com\/embed\/dashboard\/([^/?#]+)/);
      if (m) {
        lastToken = m[1];
        lastFrame = f;
        const dp = jwtDatePicker(m[1]);
        const dpOk = !expectDp || (dp != null && dp.includes(expectDp));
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
    await page.goto(`${BASE}${REPORT_PATH}`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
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

    // Rango futuro: hoy (MX) → hoy + (RANGE_DAYS - 1).
    const startISO = getMexicoToday();
    const endISO = addDaysISO(startISO, Math.max(0, RANGE_DAYS - 1));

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
