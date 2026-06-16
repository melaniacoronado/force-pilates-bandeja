/**
 * export-clients.ts
 * Baja los contactos de FitTune desde el reporte
 *   Analítica → Reportes → "Detalles de contacto"
 *   URL: https://admin.fitune.io/admin/app/custom-reports/contact-details
 *
 * Camino PRINCIPAL (2026-06-09): API de embed de Metabase, NO scraping.
 *   El reporte es un dashboard de Metabase embebido en un iframe. Su export CSV
 *   ("..." → "Download results" → .csv → Download) pega a:
 *     https://fitune.metabaseapp.com/api/embed/dashboard/{JWT}/dashcard/1383/card/719/csv?parameters=...&format_rows=true
 *   El {JWT} (token corto, ~10 min) viene en el src del iframe y lleva LOCKED el
 *   provider (tenant de Force) y el rango de fecha (date_picker). Leemos el token
 *   del iframe y hacemos fetch del CSV — sin renderizar/scrapear el grid (que es
 *   lo que tardaba >50s y tronaba el timeout de Vercel). Ver
 *   `fetchContactsCsvViaMetabaseApi`.
 *
 * Fallback: si la API no responde, caemos al SCRAPE del grid (código abajo).
 *
 * El CSV de "Download results" trae headers en español: Fecha de creación,
 * Nombre (COMPLETO), Correo, Segmento, …, Móvil, …, Total recibido, **ID**.
 * La columna ID = fitune_id (antes se perdía por virtualización). El parser
 * (`sync-clients.ts: detectColumns`) ya mapea todo: Nombre→nombre (se parte),
 * Correo→email, Móvil→teléfono, ID→fitune_id. Matching por fitune_id (fallback
 * email).
 *
 * Por qué Browserbase: admin.fitune.io está detrás de Cloudflare Turnstile con
 * `cf_clearance` atado a IP residencial. Browserbase pasa el Cloudflare para
 * poder leer el token del iframe. (El endpoint de Metabase NO está tras
 * Cloudflare — se autentica solo con el JWT.)
 *
 * Filtro "Fecha de creación" (dropdown): Hoy · Ayer · Semana anterior · 7 días ·
 * 30 días · Mes anterior · 3 meses · 12 meses · Fechas específicas. Manual="Hoy".
 * El rango elegido se refleja en el date_picker del JWT.
 */

import type { Page, Frame } from "playwright-core";
import { getAuthenticatedContext, FituneSessionExpiredError } from "./browser";
import { assertFituneSessionOnPage } from "./auth";
import { gotoWithRetry } from "./nav";
import { getMexicoToday } from "@/lib/dates";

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
 *
 * Devuelve `changed`: true solo si REALMENTE clickeó (el iframe se regenera con
 * un token nuevo). Si el filtro ya estaba en el rango deseado, `changed=false` —
 * el caller NO debe esperar un token "fresco" en ese caso (el actual ya es el
 * correcto), porque el iframe no se regenera y la espera se agota en vano.
 */
async function selectDateRange(
  page: Page,
  label: string
): Promise<{ ok: boolean; changed: boolean }> {
  try {
    // El trigger del filtro en FitTune (Vue) es <a id="toggle-ranges">
    // (confirmado por Mel en DevTools). Está en el documento PRINCIPAL — el grid
    // sí vive en el iframe de Metabase, pero el filtro de fecha no.
    const toggle = page.locator("#toggle-ranges");

    // FitTune RECUERDA el filtro del reporte. Si el trigger ya muestra el rango
    // deseado, no hace falta abrir el dropdown ni clickear nada (y evitamos el
    // warning falso). Confirmado por Mel: la opción es exactamente "30 días
    // anteriores" y persiste entre sesiones.
    try {
      const current = (await toggle.first().textContent({ timeout: 4_000 })) ?? "";
      const norm = (s: string) =>
        s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
      if (norm(current).includes(norm(label))) {
        console.log(`[fitune:clients] filtro de fecha ya estaba en "${label}" (sin tocar)`);
        return { ok: true, changed: false };
      }
    } catch {
      // si no se pudo leer el trigger, seguimos con el flujo normal de abrir+clickear
    }

    let opened = false;
    try {
      await toggle.first().waitFor({ state: "visible", timeout: 12_000 });
      await toggle.first().click({ timeout: 6_000 });
      opened = true;
      console.log("[fitune:clients] trigger #toggle-ranges clickeado");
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
      console.warn("[fitune:clients] no encontré el trigger del filtro de fecha");
      return { ok: false, changed: false };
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
      // Matcheo TOLERANTE: el texto exacto del dropdown de FitTune var\u00eda ("30
      // d\u00edas" vs "30 d\u00edas anteriores" vs "\u00daltimos 30 d\u00edas"), as\u00ed que adem\u00e1s del
      // match exacto aceptamos por "clave suelta" = las 2 primeras palabras del
      // target (ej. "30 dias"). As\u00ed pesca la opci\u00f3n aunque cambie el sufijo.
      const loose = t.split(" ").slice(0, 2).join(" "); // ej. "30 dias", "semana anterior"
      const matches = (raw: string): boolean => {
        const o = norm(raw);
        if (!o) return false;
        if (o === t) return true;
        if (o === loose) return true;
        // "incluye" solo si la clave es espec\u00edfica (evita falsos positivos).
        if (loose.length >= 4 && o.includes(loose)) return true;
        return false;
      };
      const els = Array.from(
        document.querySelectorAll(
          '[role="option"], [role="menuitem"], li, button, a, div'
        )
      ).filter((el) => {
        const he = el as HTMLElement;
        return (
          he.offsetParent !== null &&
          (he.textContent || "").length < 40 &&
          matches(he.textContent || "")
        );
      });
      // Preferir el match m\u00e1s corto (la opci\u00f3n "30 d\u00edas" sobre un contenedor que
      // tambi\u00e9n incluya el texto), y entre iguales el \u00faltimo (el item real).
      els.sort(
        (a, b) => (a.textContent || "").length - (b.textContent || "").length
      );
      const target_el = els[0] as HTMLElement | undefined;
      if (target_el) {
        target_el.click();
        return true;
      }
      return false;
    }, label);

    if (clicked) {
      console.log(`[fitune:clients] filtro de fecha → "${label}"`);
      // El grid se re-renderiza en el iframe; ese wait lo cubre la función
      // principal (poll de frames). Aquí solo un settle corto.
      await page.waitForTimeout(1_000);
    } else {
      console.warn(
        `[fitune:clients] no pude clickear la opción "${label}"; dejo el filtro actual`
      );
      await page.keyboard.press("Escape").catch(() => undefined);
    }
    return { ok: clicked, changed: clicked };
  } catch (e) {
    console.warn("[fitune:clients] selectDateRange falló (no bloqueante):", String(e));
    return { ok: false, changed: false };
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

// ── Camino rápido: API de embed de Metabase ──────────────────────────────────
// El reporte de contactos es un dashboard de Metabase embebido en un iframe. El
// botón "..." → "Download results" → CSV pega a:
//   https://fitune.metabaseapp.com/api/embed/dashboard/{TOKEN}/dashcard/{D}/card/{C}/csv?parameters=...&format_rows=true
// donde TOKEN es un JWT corto (~10 min) que FitTune genera y mete en el src del
// iframe. El JWT lleva LOCKED el provider (tenant de Force) y el rango de fecha
// (date_picker). Los params del query son los OTROS filtros (todos null).
//
// Sacar el CSV por aquí evita renderizar/scrapear el grid (lo lento que tronaba
// el timeout): solo necesitamos leer el TOKEN del iframe y hacer un fetch.
// dashcard/card/dashboard son estables; se pueden overridear por env si cambian.
const MB_DASHCARD = process.env.FITUNE_CONTACTS_DASHCARD ?? "1383";
const MB_CARD = process.env.FITUNE_CONTACTS_CARD ?? "719";
// Query `parameters` (los filtros enabled, todos null) — copiado tal cual del
// request real (2026-06-09). Doble-encodeado a propósito (así viaja en la URL).
const MB_PARAMS =
  "%7B%22mes_de_cumplea%25C3%25B1os%22%3Anull%2C%22nombre%22%3Anull%2C%22correo%22%3Anull%2C%22segmento%22%3Anull%2C%22origen_de_prospecto%22%3Anull%2C%22estado_de_exenci%25C3%25B3n_de_responsabilidad%22%3Anull%2C%22compr%25C3%25B3_oferta_inicial%22%3Anull%2C%22membres%25C3%25ADas_activas%22%3Anull%7D";

/** Suma days a un ISO YYYY-MM-DD usando aritmética de calendario local (sin TZ). */
function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(
    dt.getDate()
  ).padStart(2, "0")}`;
}

/** Decodifica el `date_picker` del payload del JWT de embed (sin verificar firma). */
function jwtDatePicker(token: string): string | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const json = JSON.parse(
      Buffer.from(
        payload.replace(/-/g, "+").replace(/_/g, "/"),
        "base64"
      ).toString("utf8")
    );
    return json?.params?.date_picker ?? null;
  } catch {
    return null;
  }
}

/**
 * Intenta bajar el CSV de contactos por la API de embed de Metabase.
 * Devuelve el CSV (texto) o null si no se pudo (para caer al scrape).
 *
 * `expectDate` (YYYY-MM-DD) = el día que esperamos en el JWT (solo rango "Hoy";
 * "" para otros rangos). La fecha va LOCKED en el JWT y el iframe se regenera al
 * cambiar el filtro, así que esperamos a un token "fresco":
 *   - Si expectDate está set → uno cuyo date_picker ya sea de hoy.
 *   - `avoidToken` = el token que había ANTES de cambiar el rango; esperamos a
 *     uno DISTINTO (= ya se regeneró con el rango nuevo). Evita leer el viejo.
 */
async function fetchContactsCsvViaMetabaseApi(
  page: Page,
  expectDate: string,
  avoidToken: string | null
): Promise<string | null> {
  // 1. Leer un TOKEN "fresco" del iframe de Metabase (frame metabaseapp.com).
  let token: string | null = null;
  let mbFrame: Frame | null = null;
  let lastToken: string | null = null;
  let lastFrame: Frame | null = null;

  // Metabase puede correr la fecha del picker ±1 día (la interpreta en UTC), así
  // que validamos con tolerancia de ±1 día en vez de igualdad exacta (mismo
  // criterio que el sync de reservas).
  const expectDates = expectDate
    ? [expectDate, addDaysISO(expectDate, -1), addDaysISO(expectDate, 1)]
    : null;

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !token) {
    for (const f of page.frames()) {
      const m = f
        .url()
        .match(/metabaseapp\.com\/embed\/dashboard\/([^/?#]+)/);
      if (m) {
        lastToken = m[1];
        lastFrame = f;
        const dp = jwtDatePicker(m[1]);
        const dateOk =
          !expectDates || (dp != null && expectDates.some((d) => dp.includes(d)));
        const fresh = !avoidToken || m[1] !== avoidToken;
        if (dateOk && fresh) {
          token = m[1];
          mbFrame = f;
        }
        break;
      }
    }
    if (!token) await page.waitForTimeout(1_000);
  }
  // Si nunca apareció el token "fresco" pero sí hubo iframe, usar el último
  // (best effort; el sync es upsert no-destructivo, peor caso trae otro rango).
  if (!token && lastToken && lastFrame) {
    console.warn(
      `[fitune:clients] token fresco no apareció; uso el último (dp=${jwtDatePicker(lastToken)})`
    );
    token = lastToken;
    mbFrame = lastFrame;
  }
  if (!token || !mbFrame) {
    console.warn("[fitune:clients] no encontré el token del iframe de Metabase");
    return null;
  }

  const csvUrl =
    `https://fitune.metabaseapp.com/api/embed/dashboard/${token}` +
    `/dashcard/${MB_DASHCARD}/card/${MB_CARD}/csv` +
    `?parameters=${MB_PARAMS}&format_rows=true&pivot_results=false`;

  console.log("[fitune:clients] pidiendo CSV directo a Metabase embed API...");
  // 2. Fetch DESDE el frame (same-origin metabaseapp.com → sin CORS). El embed
  //    autentica por el JWT en la URL, no por cookies (credentials: omit).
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
      `[fitune:clients] CSV API falló (status=${res?.status ?? "?"}). Caigo a scrape.`
    );
    return null;
  }
  const head = res.text.slice(0, 400).toLowerCase();
  if (!/correo|nombre|email|mail/.test(head)) {
    console.warn(
      "[fitune:clients] respuesta API no parece CSV de contactos. Caigo a scrape."
    );
    return null;
  }
  console.log(
    `[fitune:clients] CSV recibido de Metabase API (${res.text.length} chars)`
  );
  return res.text;
}

/**
 * Devuelve un CSV con los contactos del reporte para el rango pedido.
 * Camino principal: API de embed de Metabase (rápido). Fallback: scrape del grid.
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

    // Navegamos DIRECTO al reporte (evitamos la navegación extra al home que
    // hacía ensureFituneSession — cada paso por Cloudflare cuesta ~10-15s en
    // Browserbase). La sesión se valida sobre esta misma página.
    console.log(`[fitune:clients] Navegando directo a ${REPORT_PATH} (rango="${range}")...`);
    // Reintento si el SPA redirige a su página default (browser frío en Steel).
    await gotoWithRetry(page, `${BASE}${REPORT_PATH}`, REPORT_PATH, {
      label: "fitune:clients",
    });
    await assertFituneSessionOnPage(page);
    console.log("[fitune:clients] URL:", page.url());

    await page
      .getByText("Detalles de contacto", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 30_000 })
      .catch(() =>
        console.warn("[fitune:clients] heading del reporte no apareció en 30s")
      );
    // NO esperamos networkidle: el iframe de Metabase mantiene la red ocupada y
    // nunca llega a idle (desperdiciaría presupuesto). Un settle corto basta.
    await page.waitForTimeout(1_500);

    // Token del iframe ANTES de cambiar el rango — para esperar a que se
    // regenere con el rango nuevo (no leer el viejo).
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

    // Seleccionar el rango LO ANTES posible: el filtro (#toggle-ranges) está en
    // el shell de FitTune (carga rápido) y al cambiarlo el iframe de Metabase
    // carga UNA sola vez con el rango correcto → ahorra presupuesto.
    const rangeSel = await selectDateRange(page, range);

    // ── Camino rápido: pedir el CSV a la API de embed de Metabase ────────────
    // Evita renderizar/scrapear el grid (lo lento). Si funciona, salimos ya.
    // Pequeño settle para que el iframe se regenere con el JWT del rango elegido.
    await page.waitForTimeout(2_000);
    // El rango "Hoy" se traduce a date_picker = fecha de hoy en MX (la zona del
    // negocio). Para otros rangos no validamos fecha (expectDate = "").
    const expectDate = range === "Hoy" ? getMexicoToday() : "";
    // Si el filtro NO se cambió (ya estaba en el rango deseado), el iframe no se
    // regenera y el token nunca será "distinto" a tokenBefore → no exigir uno
    // fresco (si no, esperaríamos 15s en vano y caeríamos al fallback). Solo
    // exigimos token fresco cuando de verdad cambiamos el filtro.
    const avoidToken = rangeSel.changed ? tokenBefore : null;
    const apiCsv = await fetchContactsCsvViaMetabaseApi(
      page,
      expectDate,
      avoidToken
    ).catch((e) => {
      console.warn("[fitune:clients] API de Metabase tiró excepción:", String(e));
      return null;
    });
    if (apiCsv) return apiCsv;
    console.log("[fitune:clients] API no disponible; uso el scrape del grid (fallback).");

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
          ? "[fitune:clients] grid detectado en iframe de Metabase"
          : "[fitune:clients] grid NO apareció en 38s; intento scrape igual"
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
      `[fitune:clients] scrape OK · ${rows.length} filas · headers=[${headers.join(" | ")}]`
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
