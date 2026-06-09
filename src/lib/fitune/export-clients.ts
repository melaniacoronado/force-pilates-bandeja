/**
 * export-clients.ts
 * Lee los contactos de FitTune desde el reporte
 *   Analítica → Reportes → "Detalles de contacto"
 *   URL: https://admin.fitune.io/admin/app/custom-reports/contact-details
 * (confirmado por Mel con screenshots, 2026-06-08).
 *
 * Por qué SCRAPING de la tabla y no el botón de descarga:
 *   El ícono de descarga del reporte es `data-testid="export-as-pdf-button"` /
 *   aria-label="Download as PDF" → exporta **PDF**, no CSV. Parsear un PDF de
 *   tabla es frágil. Como solo traemos una ventana chica ("Hoy" para el botón
 *   manual, "Ayer" para el cron = pocas filas), leer la tabla ya renderizada en
 *   el DOM es más simple y robusto. Devolvemos un CSV armado a mano para reusar
 *   el parser/upsert existente (sync-clients.ts) sin cambios.
 *
 * Por qué Browserbase: admin.fitune.io está detrás de Cloudflare Turnstile con
 * `cf_clearance` atado a IP residencial. Browserbase corre el browser headed en
 * IP residencial con stealth (igual que las escrituras).
 *
 * Columnas del reporte: #, Fecha de creación, Nombre (COMPLETO, no separado),
 * Correo, Segmento, Fecha de nacimiento, Edad, Género, Móvil. El parser detecta
 * columnas difuso: Nombre→nombre (se parte), Correo→email, Móvil→teléfono. NO hay
 * ID de FitTune → el matching cae a email.
 *
 * Filtro "Fecha de creación" (dropdown con opciones exactas): Hoy · Ayer ·
 * Semana anterior · 7 días anteriores · 30 días anteriores · Mes anterior ·
 * 3 meses anteriores · 12 meses anteriores · Fechas específicas. Manual="Hoy",
 * cron="Ayer" (ver run-clients-sync.ts).
 */

import type { Page, Frame } from "playwright-core";
import { getAuthenticatedContext, FituneSessionExpiredError } from "./browser";
import { ensureFituneSession } from "./auth";

const BASE = "https://admin.fitune.io/admin";
const REPORT_PATH = "/app/custom-reports/contact-details";

/** Opciones exactas del dropdown de fecha (de la captura de Mel). */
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

export interface ExportOptions {
  /** Etiqueta exacta del filtro de fecha. Default "Hoy". */
  range?: string;
}

export class FituneExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FituneExportError";
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Arma una fila CSV con quoting correcto. */
function csvField(v: string): string {
  if (/[",\r\n]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}
function rowsToCsv(headers: string[], rows: Record<string, string>[]): string {
  const lines = [headers.map(csvField).join(",")];
  for (const r of rows) {
    lines.push(headers.map((h) => csvField(r[h] ?? "")).join(","));
  }
  return lines.join("\n");
}

/**
 * Selecciona una opción del filtro "Fecha de creación" por su etiqueta exacta.
 */
async function selectDateRange(page: Page, label: string): Promise<boolean> {
  try {
    // El trigger del filtro en FitTune (Vue) es <a id="toggle-ranges">
    // (confirmado por Mel en DevTools). Está en el documento PRINCIPAL — el grid
    // sí vive en el iframe de Metabase, pero el filtro de fecha no.
    let opened = false;
    const toggle = page.locator("#toggle-ranges");
    try {
      await toggle.first().waitFor({ state: "visible", timeout: 12_000 });
      await toggle.first().click({ timeout: 6_000 });
      opened = true;
      console.log("[fitune:export] trigger #toggle-ranges clickeado");
    } catch {
      // Fallback por texto exacto del rango (ahora incluye <a>).
      opened = await page.evaluate((ranges: string[]) => {
        const norm = (s: string) =>
          s
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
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
      console.warn("[fitune:export] no encontré el trigger del filtro de fecha");
      return false;
    }
    await page.waitForTimeout(700);

    const clicked = await page.evaluate((target: string) => {
      const norm = (s: string) =>
        s
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .replace(/\s+/g, " ")
          .trim();
      const t = norm(target);
      const els = Array.from(
        document.querySelectorAll(
          '[role="option"], [role="menuitem"], li, button, a, div'
        )
      ).filter((el) => {
        const he = el as HTMLElement;
        return (
          norm(he.textContent || "") === t &&
          he.offsetParent !== null &&
          (he.textContent || "").length < 40
        );
      });
      const target_el = els[els.length - 1] as HTMLElement | undefined;
      if (target_el) {
        target_el.click();
        return true;
      }
      return false;
    }, label);

    if (clicked) {
      console.log(`[fitune:export] filtro de fecha → "${label}"`);
      // El grid se re-renderiza en el iframe; ese wait lo cubre la función
      // principal (poll de frames). Aquí solo un settle corto.
      await page.waitForTimeout(1_000);
    } else {
      console.warn(
        `[fitune:export] no pude clickear la opción "${label}"; dejo el filtro actual`
      );
      await page.keyboard.press("Escape").catch(() => undefined);
    }
    return clicked;
  } catch (e) {
    console.warn("[fitune:export] selectDateRange falló (no bloqueante):", String(e));
    return false;
  }
}

interface ScrapeResult {
  ok: boolean;
  headers: string[];
  rows: Record<string, string>[];
  diag?: string;
}

/**
 * Lee la tabla del reporte desde el DOM. Mapea por header (no por índice fijo)
 * para sobrevivir a cambios de orden/columnas. Devuelve ok=false con diag si no
 * encuentra la tabla (para distinguir "0 clientes nuevos" de "scraper roto").
 */
async function scrapeReportTable(ctx: Page | Frame): Promise<ScrapeResult> {
  return ctx.evaluate(() => {
    const txt = (el: Element | null) =>
      (el?.textContent || "").replace(/\s+/g, " ").trim();

    // ── Estrategia 1: DataGrid de FitTune (la real, confirmada por Mel) ───────
    // Es un grid virtualizado: cada celda es role="gridcell" con
    // data-column-id="<nombre de columna>", dentro de un role="row" con
    // data-dataset-index="<n>". El grid está partido en "quadrants" (pinned #
    // + center), así que celdas de la misma fila pueden estar en varios row
    // elements con el mismo data-dataset-index → se mergean por ese índice.
    // OJO virtualización horizontal: columnas muy a la derecha (ej. Móvil)
    // pueden no estar renderizadas; Nombre/Correo (izquierda) siempre lo están.
    {
      const gridCells = Array.from(
        document.querySelectorAll('[role="gridcell"][data-column-id]')
      );
      if (gridCells.length > 0) {
        const rowMap = new Map<string, Record<string, string>>();
        const colSet = new Set<string>();
        for (const cell of gridCells) {
          const colId = cell.getAttribute("data-column-id") || "";
          if (!colId) continue;
          const rowEl = cell.closest('[role="row"][data-dataset-index]');
          const idx = rowEl?.getAttribute("data-dataset-index");
          if (idx == null) continue;
          colSet.add(colId);
          const obj = rowMap.get(idx) ?? {};
          const t = txt(cell);
          if (t || !(colId in obj)) obj[colId] = t;
          rowMap.set(idx, obj);
        }
        const headers = Array.from(colSet);
        // Cada fila lleva su índice de dataset (__rowkey) para poder MERGEAR
        // pasadas de scroll (la virtualización horizontal hace que en una sola
        // pasada falten columnas de la derecha como Mobile / partners_customer_id).
        const rows: Record<string, string>[] = [];
        Array.from(rowMap.entries()).forEach(([idx, obj]) => {
          if (Object.values(obj).some((v) => v && v.length > 0)) {
            rows.push({ __rowkey: "i" + idx, ...obj });
          }
        });
        if (rows.length > 0 && headers.some((h) => /correo|email|mail/i.test(h))) {
          return { ok: true, headers, rows };
        }
      }
    }

    // ── Estrategia 2: <table> real (por si cambian a Mantine Table) ──────────
    const tables = Array.from(document.querySelectorAll("table"));
    for (const table of tables) {
      let headerCells = Array.from(table.querySelectorAll("thead th, thead td"));
      if (headerCells.length === 0) {
        // algunos render no usan thead; tomar la primera fila como header
        const firstRow = table.querySelector("tr");
        if (firstRow) headerCells = Array.from(firstRow.querySelectorAll("th, td"));
      }
      const headers = headerCells.map(txt);
      const hasNombre = headers.some((h) => /nombre/i.test(h));
      const hasCorreo = headers.some((h) => /correo|email|mail/i.test(h));
      if (!hasNombre || !hasCorreo) continue;

      const bodyRows = Array.from(
        table.querySelectorAll("tbody tr")
      ).length
        ? Array.from(table.querySelectorAll("tbody tr"))
        : Array.from(table.querySelectorAll("tr")).slice(1);

      const rows: Record<string, string>[] = [];
      for (const tr of bodyRows) {
        const cells = Array.from(tr.querySelectorAll("td, th"));
        if (cells.length === 0) continue;
        const obj: Record<string, string> = {};
        headers.forEach((h, i) => {
          if (h) obj[h] = txt(cells[i] ?? null);
        });
        // saltar filas vacías
        if (Object.values(obj).some((v) => v && v.length > 0)) rows.push(obj);
      }

      return { ok: true, headers, rows };
    }

    // ── Fallback: grid con roles ARIA (Mantine DataTable/virtualizado) ───────
    const grids = Array.from(
      document.querySelectorAll('[role="table"], [role="grid"]')
    );
    for (const grid of grids) {
      const headerCells = Array.from(
        grid.querySelectorAll('[role="columnheader"]')
      );
      const headers = headerCells.map(txt);
      const hasNombre = headers.some((h) => /nombre/i.test(h));
      const hasCorreo = headers.some((h) => /correo|email|mail/i.test(h));
      if (!hasNombre || !hasCorreo) continue;

      const allRows = Array.from(grid.querySelectorAll('[role="row"]'));
      const rows: Record<string, string>[] = [];
      for (const r of allRows) {
        const cells = Array.from(
          r.querySelectorAll('[role="cell"], [role="gridcell"]')
        );
        if (cells.length === 0) continue; // probablemente la fila de header
        const obj: Record<string, string> = {};
        headers.forEach((h, i) => {
          if (h) obj[h] = txt(cells[i] ?? null);
        });
        if (Object.values(obj).some((v) => v && v.length > 0)) rows.push(obj);
      }
      return { ok: true, headers, rows };
    }

    // ── Fallback geométrico: anclar en correos y alinear por columna ─────────
    // Funciona aunque sea div-grid sin roles. Detecta la banda de headers por
    // texto y asigna cada celda al header cuyo centro-x se le acerca más.
    const KNOWN_H = [
      "nombre",
      "correo",
      "movil",
      "telefono",
      "fecha de creacion",
      "segmento",
      "edad",
      "genero",
      "fecha de nacimiento",
    ];
    const leafEls = Array.from(document.querySelectorAll("*")).filter((el) => {
      const he = el as HTMLElement;
      return (
        el.children.length === 0 &&
        he.offsetParent !== null &&
        (he.textContent || "").trim().length > 0
      );
    }) as HTMLElement[];

    const headerLeafs = leafEls.filter((el) =>
      KNOWN_H.includes(
        (el.textContent || "")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .replace(/\s+/g, " ")
          .trim()
      )
    );
    const nombreH = headerLeafs.find((e) => /nombre/i.test(e.textContent || ""));
    const correoH = headerLeafs.find((e) =>
      /correo|email|mail/i.test(e.textContent || "")
    );
    if (nombreH && correoH) {
      const headerY = nombreH.getBoundingClientRect().top;
      // headers en la misma banda (±15px)
      const cols = headerLeafs
        .filter((e) => Math.abs(e.getBoundingClientRect().top - headerY) < 15)
        .map((e) => ({
          label: (e.textContent || "").trim(),
          cx:
            e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2,
        }))
        .sort((a, b) => a.cx - b.cx);

      // Celdas = leafs debajo de la banda de headers.
      const cells = leafEls
        .filter((e) => e.getBoundingClientRect().top > headerY + 15)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return {
            text: (e.textContent || "").trim(),
            y: Math.round(r.top),
            cx: r.left + r.width / 2,
          };
        })
        .filter((c) => c.text.length > 0);

      // Agrupar por fila (y similar, ±12px).
      const rowsMap = new Map<number, typeof cells>();
      for (const c of cells) {
        let key = Array.from(rowsMap.keys()).find((k) => Math.abs(k - c.y) < 12);
        if (key === undefined) key = c.y;
        const arr = rowsMap.get(key) ?? [];
        arr.push(c);
        rowsMap.set(key, arr);
      }

      const nearestCol = (cx: number) =>
        cols.reduce((best, col) =>
          Math.abs(col.cx - cx) < Math.abs(best.cx - cx) ? col : best
        );

      const rows: Record<string, string>[] = [];
      const sortedKeys = Array.from(rowsMap.keys()).sort((a, b) => a - b);
      for (const k of sortedKeys) {
        const obj: Record<string, string> = {};
        for (const c of rowsMap.get(k)!) {
          const col = nearestCol(c.cx);
          // concatenar si dos textos caen en la misma columna
          obj[col.label] = obj[col.label] ? `${obj[col.label]} ${c.text}` : c.text;
        }
        // requiere algo que parezca correo para contar como fila de contacto
        if (Object.values(obj).some((v) => /@/.test(v))) rows.push(obj);
      }
      if (rows.length > 0) {
        return { ok: true, headers: cols.map((c) => c.label), rows };
      }
    }

    // No encontramos nada → diag.
    const diag = {
      tableCount: tables.length,
      gridCount: grids.length,
      sampleHeaders: tables
        .slice(0, 3)
        .map((t) =>
          Array.from(t.querySelectorAll("th"))
            .map((th) => (th.textContent || "").trim())
            .slice(0, 12)
        ),
      ariaHeaders: Array.from(
        document.querySelectorAll('[role="columnheader"]')
      )
        .map((h) => (h.textContent || "").trim())
        .slice(0, 12),
      bodyTextLen: document.body?.innerText?.length ?? 0,
    };
    return { ok: false, headers: [], rows: [], diag: JSON.stringify(diag) };
  });
}

/**
 * Corre el scrape en TODOS los frames (por si el reporte vive en un iframe).
 * Devuelve el primer resultado ok; si ninguno, el último (con diag).
 */
async function scrapeAllFrames(page: Page): Promise<ScrapeResult> {
  let last: ScrapeResult = {
    ok: false,
    headers: [],
    rows: [],
    diag: "sin frames evaluables",
  };
  for (const frame of page.frames()) {
    try {
      const res = await scrapeReportTable(frame);
      if (res.ok && res.rows.length > 0) return res;
      last = res;
    } catch (e) {
      last = { ok: false, headers: [], rows: [], diag: String(e) };
    }
  }
  return last;
}

/** Diag rico del estado de la página (para saber dónde quedamos si falla). */
async function richDiag(page: Page): Promise<string> {
  try {
    const main = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      bodyText: (document.body?.innerText || "").slice(0, 800),
      iframes: Array.from(document.querySelectorAll("iframe")).map((f) =>
        (f as HTMLIFrameElement).getAttribute("src")
      ),
      gridcells: document.querySelectorAll('[role="gridcell"][data-column-id]')
        .length,
      tableRoot: !!document.querySelector('[data-testid="table-root"]'),
    }));
    const frames = page.frames().map((f) => f.url());
    return JSON.stringify({ ...main, frameUrls: frames });
  } catch (e) {
    return `richDiag falló: ${String(e)}`;
  }
}

/**
 * Mueve el scroll del contenedor del grid (en el iframe de Metabase) a una
 * fracción horizontal y, opcionalmente, al fondo. Devuelve true si algo se movió.
 * Sirve para renderizar las columnas virtualizadas de la derecha (Mobile,
 * partners_customer_id) y filas de abajo.
 */
async function scrollGrid(
  page: Page,
  leftFrac: number,
  toBottom: boolean
): Promise<boolean> {
  for (const f of page.frames()) {
    const r = await f
      .evaluate(
        (args: { lf: number; bottom: boolean }) => {
          const sc = document.querySelector(
            '[data-testid="table-scroll-container"]'
          ) as HTMLElement | null;
          if (!sc) return null;
          const beforeL = sc.scrollLeft;
          const beforeT = sc.scrollTop;
          sc.scrollLeft = Math.round((sc.scrollWidth - sc.clientWidth) * args.lf);
          if (args.bottom) sc.scrollTop = sc.scrollHeight;
          return {
            moved: sc.scrollLeft !== beforeL || sc.scrollTop !== beforeT,
          };
        },
        { lf: leftFrac, bottom: toBottom }
      )
      .catch(() => null);
    if (r) return r.moved;
  }
  return false;
}

/**
 * Devuelve un CSV (armado a mano desde el scrape de la tabla) con los contactos
 * del reporte para el rango pedido.
 */
export async function fetchClientsCsvFromFitune(
  opts: ExportOptions = {}
): Promise<string> {
  const range = opts.range ?? "Hoy";
  let browser:
    | Awaited<ReturnType<typeof getAuthenticatedContext>>["browser"]
    | null = null;
  try {
    const ctx = await getAuthenticatedContext();
    browser = ctx.browser;
    const page = await ctx.context.newPage();
    await ensureFituneSession(page);

    console.log(`[fitune:export] Navegando a ${REPORT_PATH} (rango="${range}")...`);
    await page.goto(`${BASE}${REPORT_PATH}`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    console.log("[fitune:export] URL:", page.url());

    await page
      .getByText("Detalles de contacto", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 30_000 })
      .catch(() =>
        console.warn("[fitune:export] heading del reporte no apareció en 30s")
      );
    // NO esperamos networkidle: el iframe de Metabase mantiene la red ocupada y
    // nunca llega a idle (desperdiciaría presupuesto). Un settle corto basta.
    await page.waitForTimeout(1_500);

    // Seleccionar el rango LO ANTES posible: el filtro (#toggle-ranges) está en
    // el shell de FitTune (carga rápido) y al cambiarlo el iframe de Metabase
    // carga UNA sola vez con el rango correcto → ahorra presupuesto.
    await selectDateRange(page, range);

    // El grid (tabla) vive DENTRO del iframe de Metabase
    // (fitune.metabaseapp.com/embed/dashboard/...). Esperamos a que aparezca en
    // ALGÚN frame, hasta 38s (Vercel Hobby corta a 60s, ya gastamos ~15s).
    {
      const deadline = Date.now() + 38_000;
      let found = false;
      while (Date.now() < deadline && !found) {
        for (const f of page.frames()) {
          const n = await f
            .locator(
              '[data-testid="table-root"], [role="gridcell"][data-column-id]'
            )
            .count()
            .catch(() => 0);
          if (n > 0) {
            found = true;
            break;
          }
        }
        if (!found) await page.waitForTimeout(2_000);
      }
      console.log(
        found
          ? "[fitune:export] grid detectado en iframe de Metabase"
          : "[fitune:export] grid NO apareció en 38s; intento scrape igual"
      );
    }

    // Scrapear barriendo el grid horizontalmente: por la virtualización
    // horizontal, en una sola pasada faltan las columnas de la derecha (Mobile,
    // partners_customer_id). Barremos scrollLeft 0 → mitad → derecha y al final
    // bajamos, MERGEANDO por __rowkey (índice de fila) para combinar las celdas
    // de cada pasada. Reintenta si aún no hidrata.
    const byKey = new Map<string, Record<string, string>>();
    const headerSet = new Set<string>();
    let scraperOk = false;
    let lastDiag = "";
    const hFractions = [0, 0.5, 1]; // posiciones horizontales a barrer

    for (let i = 0; i < 9; i++) {
      const res = await scrapeAllFrames(page);
      if (!res.ok) {
        lastDiag = res.diag ?? "";
        await page.waitForTimeout(2_500); // aún no hidrata → reintentar
        continue;
      }
      scraperOk = true;
      for (const h of res.headers) headerSet.add(h);
      const emailHeader = res.headers.find((h) => /correo|email|mail/i.test(h));
      for (const row of res.rows) {
        const key =
          row.__rowkey ||
          (emailHeader ? row[emailHeader] : "")?.toLowerCase().trim() ||
          JSON.stringify(row);
        byKey.set(key, { ...(byKey.get(key) ?? {}), ...row });
      }

      // Avanzar el scroll: barrer horizontal y, en la última posición, bajar.
      const hIdx = Math.min(i, hFractions.length - 1);
      const atRightEdge = hIdx >= hFractions.length - 1;
      const moved = await scrollGrid(page, hFractions[hIdx], atRightEdge);
      await page.waitForTimeout(700);
      if (atRightEdge && !moved) break; // ya barrimos todo y no se movió
    }

    if (!scraperOk) {
      const rd = await richDiag(page);
      throw new FituneExportError(
        "No encontré la tabla de contactos en el reporte. " +
          `scrapeDiag=${lastDiag} · pageDiag=${rd}. ` +
          "Revisar logs/diag y ajustar scrapeReportTable."
      );
    }

    const headers = Array.from(headerSet);
    const rows = Array.from(byKey.values());
    console.log(
      `[fitune:export] scrape OK · ${rows.length} filas · headers=[${headers.join(" | ")}]`
    );

    // Si no hay header de correo en absoluto, algo está raro.
    if (!headers.some((h) => /correo|email|mail/i.test(h))) {
      throw new FituneExportError(
        `La tabla no tiene columna de correo. headers=[${headers.join(" | ")}]`
      );
    }

    return rowsToCsv(headers, rows);
  } catch (err) {
    if (err instanceof FituneSessionExpiredError) throw err;
    if (err instanceof FituneExportError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new FituneExportError(`Error leyendo contactos de FitTune: ${msg}`);
  } finally {
    if (browser) await browser.close();
  }
}
