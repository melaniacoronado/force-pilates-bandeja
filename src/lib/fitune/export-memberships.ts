/**
 * export-memberships.ts
 * Descarga el CSV del reporte "Membresías y packs" de FitTune
 *   Analítica → Reportes → "Membresías y packs"
 *   URL: https://admin.fitune.io/admin/app/user_partner_memberships
 * (confirmado por Mel con screenshot + CSV real, 2026-06-09).
 *
 * A diferencia del reporte de contactos (Metabase embebido en iframe + export
 * PDF), este es una página NATIVA de FitTune con un botón "Exportar" que baja un
 * CSV directo. Por eso aquí NO scrapeamos el grid: capturamos el CSV de la red.
 *
 * El CSV trae TODO el historial (activas + canceladas, ~168 filas). El filtrado
 * a Estado="Activa" lo hace `syncMembershipsFromCsv` en código (decisión de Mel).
 * Por eso NO aplicamos filtro de fecha aquí — bajamos todo y filtramos local.
 *
 * CONFIRMADO 2026-06-10: el "Exportar" arma el CSV en el navegador (Blob) y lo
 * descarga SIN pegarle a ningún endpoint (las "URLs candidatas" eran puro Google
 * Analytics). Por eso la captura principal es el HOOK del blob.
 *
 * Estrategia de captura (capas):
 *   0. HOOK anti-blob (LA que aplica): antes de clickear, override de
 *      URL.createObjectURL + del click de <a download> para leer el texto del CSV
 *      directo de memoria (blob: o data:). Ver el page.evaluate más abajo.
 *   1. Capturar la RESPONSE de red cuyo body parezca el CSV (por si cambian a
 *      export por endpoint).
 *   2. Re-fetch in-page de una URL de export candidata.
 *   3. (DEV/local) evento `download` → createReadStream.
 *   4. Si todo falla → throw con diag rico (para ajustar el mecanismo).
 *
 * Browserbase: igual que el resto, admin.fitune.io está tras Cloudflare Turnstile
 * con cf_clearance atado a IP residencial.
 */

import type { Page } from "playwright-core";
import { getAuthenticatedContext, FituneSessionExpiredError } from "./browser";
import { assertFituneSessionOnPage } from "./auth";

const BASE = "https://admin.fitune.io/admin";
const REPORT_PATH = "/app/user_partner_memberships";

export class FituneMembershipsExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FituneMembershipsExportError";
  }
}

/** ¿El texto parece el CSV de membresías? (header con columnas conocidas). */
function looksLikeMembershipsCsv(text: string): boolean {
  if (!text || text.length < 20) return false;
  const head = text.slice(0, 600).toLowerCase();
  const hasContacto = head.includes("contacto");
  const hasMoneyish =
    head.includes("ganancia") ||
    head.includes("membres") ||
    head.includes("metodo de pago") ||
    head.includes("método de pago") ||
    head.includes("estado");
  return hasContacto && hasMoneyish;
}

export async function fetchMembershipsCsvFromFitune(): Promise<string> {
  let browser:
    | Awaited<ReturnType<typeof getAuthenticatedContext>>["browser"]
    | null = null;
  try {
    const ctx = await getAuthenticatedContext();
    browser = ctx.browser;
    const page = await ctx.context.newPage();

    // Buffers para las capas de captura.
    const candidateResponses: string[] = [];
    const candidateUrls: string[] = [];

    page.on("response", (resp) => {
      try {
        const url = resp.url();
        const ct = (resp.headers()["content-type"] || "").toLowerCase();
        const looksExport =
          ct.includes("csv") ||
          ct.includes("application/octet-stream") ||
          /export|membership|csv|download/i.test(url);
        if (!looksExport) return;
        candidateUrls.push(url);
        // Intentar leer el body (puede fallar si es un download "real").
        resp
          .text()
          .then((t) => {
            if (looksLikeMembershipsCsv(t)) candidateResponses.push(t);
          })
          .catch(() => undefined);
      } catch {
        /* no-op */
      }
    });
    page.on("request", (req) => {
      const url = req.url();
      if (/export|membership.*csv|csv|download/i.test(url)) {
        candidateUrls.push(url);
      }
    });

    console.log(
      `[fitune:memberships] Navegando a ${REPORT_PATH} (Browserbase)...`
    );
    await page.goto(`${BASE}${REPORT_PATH}`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    await assertFituneSessionOnPage(page);
    console.log("[fitune:memberships] URL:", page.url());

    // Esperar a que el shell del reporte cargue (título o botón Exportar).
    await page
      .getByText("Membresías y packs", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 30_000 })
      .catch(() =>
        console.warn("[fitune:memberships] título del reporte no apareció en 30s")
      );
    await page.waitForTimeout(2_000);

    // Localizar el botón "Exportar".
    const exportBtn = page
      .locator(
        'button:has-text("Exportar"), a:has-text("Exportar"), [role="button"]:has-text("Exportar")'
      )
      .first();

    // ── Hook anti-blob (capa 0, la que aplica acá) ───────────────────────────
    // El "Exportar" de FitTune arma el CSV en el navegador (Blob) y lo descarga
    // sin pegarle a ningún endpoint (confirmado 2026-06-10: las "URLs candidatas"
    // eran puro Google Analytics). En Browserbase no podemos leer los bytes de un
    // download. Solución: interceptar la creación del blob ANTES de la descarga,
    // hookeando URL.createObjectURL y el click de <a download> (blob: o data:),
    // y leer el texto del CSV directo de memoria.
    await page
      .evaluate(() => {
        const w = window as unknown as { __csvCapture?: string | null };
        w.__csvCapture = null;
        const looks = (t: string) =>
          /contacto|membres|ganancia|estado|m[eé]todo de pago/i.test(
            t.slice(0, 800)
          );
        const origCreate = URL.createObjectURL.bind(URL);
        URL.createObjectURL = ((obj: Blob | MediaSource) => {
          try {
            if (obj instanceof Blob) {
              obj
                .text()
                .then((t) => {
                  if (looks(t)) w.__csvCapture = t;
                })
                .catch(() => undefined);
            }
          } catch {
            /* no-op */
          }
          return origCreate(obj as Blob);
        }) as typeof URL.createObjectURL;

        const origClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
          try {
            const href = this.href || "";
            if (this.hasAttribute("download")) {
              if (href.startsWith("data:")) {
                const comma = href.indexOf(",");
                const meta = href.slice(0, comma);
                let data = href.slice(comma + 1);
                data = /base64/i.test(meta) ? atob(data) : decodeURIComponent(data);
                if (looks(data)) w.__csvCapture = data;
              } else if (href.startsWith("blob:")) {
                fetch(href)
                  .then((r) => r.text())
                  .then((t) => {
                    if (looks(t)) w.__csvCapture = t;
                  })
                  .catch(() => undefined);
              }
            }
          } catch {
            /* no-op */
          }
          return origClick.call(this);
        };
      })
      .catch((e) =>
        console.warn("[fitune:memberships] no pude inyectar el hook de blob:", String(e))
      );

    // Preparar captura del evento download (sirve en DEV local; en Browserbase
    // probablemente no entregue bytes, pero no estorba).
    const downloadPromise = page
      .waitForEvent("download", { timeout: 8_000 })
      .catch(() => null);

    let clicked = false;
    try {
      await exportBtn.waitFor({ state: "visible", timeout: 12_000 });
      await exportBtn.click({ timeout: 6_000 });
      clicked = true;
      console.log('[fitune:memberships] botón "Exportar" clickeado');
    } catch {
      // Fallback: buscar por texto en el DOM y clickear.
      clicked = await page
        .evaluate(() => {
          const norm = (s: string) =>
            s.replace(/\s+/g, " ").trim().toLowerCase();
          const els = Array.from(
            document.querySelectorAll('button, a, [role="button"]')
          ).filter((el) => {
            const he = el as HTMLElement;
            return he.offsetParent !== null && norm(he.textContent || "") === "exportar";
          });
          const el = els[0] as HTMLElement | undefined;
          if (el) {
            el.click();
            return true;
          }
          return false;
        })
        .catch(() => false);
      if (clicked) console.log("[fitune:memberships] Exportar clickeado (fallback DOM)");
    }

    if (!clicked) {
      const diag = await richDiag(page);
      throw new FituneMembershipsExportError(
        `No encontré el botón "Exportar" en el reporte. diag=${diag}`
      );
    }

    // Dar tiempo a que el export arme el blob / dispare la red.
    await page.waitForTimeout(1_500);

    // ── Capa 0: CSV capturado del blob client-side (el hook de arriba) ───────
    for (let i = 0; i < 12; i++) {
      const cap = await page
        .evaluate(
          () =>
            (window as unknown as { __csvCapture?: string | null })
              .__csvCapture ?? null
        )
        .catch(() => null);
      if (cap && looksLikeMembershipsCsv(cap)) {
        console.log(
          `[fitune:memberships] CSV capturado del blob client-side (${cap.length} chars)`
        );
        return cap;
      }
      await page.waitForTimeout(700);
    }

    // ── Capa 1: response capturada con el CSV ────────────────────────────────
    for (let i = 0; i < 6 && candidateResponses.length === 0; i++) {
      await page.waitForTimeout(1_000);
    }
    if (candidateResponses.length > 0) {
      const csv = candidateResponses[candidateResponses.length - 1];
      console.log(
        `[fitune:memberships] CSV capturado de la red (${csv.length} chars)`
      );
      return csv;
    }

    // ── Capa 2: re-fetch in-page de una URL de export candidata ───────────────
    const uniqueUrls = Array.from(new Set(candidateUrls));
    console.log(
      `[fitune:memberships] sin body directo; URLs candidatas=${uniqueUrls.length}`
    );
    for (const url of uniqueUrls) {
      const text = await page
        .evaluate(async (u: string) => {
          try {
            const r = await fetch(u, { credentials: "include" });
            if (!r.ok) return null;
            return await r.text();
          } catch {
            return null;
          }
        }, url)
        .catch(() => null);
      if (text && looksLikeMembershipsCsv(text)) {
        console.log(
          `[fitune:memberships] CSV obtenido por re-fetch in-page (${text.length} chars) de ${url}`
        );
        return text;
      }
    }

    // ── Capa 3: evento download (DEV local) ──────────────────────────────────
    const download = await downloadPromise;
    if (download) {
      try {
        const stream = await download.createReadStream();
        if (stream) {
          const chunks: Buffer[] = [];
          for await (const chunk of stream) {
            chunks.push(Buffer.from(chunk));
          }
          const text = Buffer.concat(chunks).toString("utf-8");
          if (looksLikeMembershipsCsv(text)) {
            console.log(
              `[fitune:memberships] CSV leído del download (${text.length} chars)`
            );
            return text;
          }
        }
      } catch (e) {
        console.warn("[fitune:memberships] download.createReadStream falló:", String(e));
      }
    }

    // ── Falla → diag rico ─────────────────────────────────────────────────────
    const diag = await richDiag(page);
    throw new FituneMembershipsExportError(
      "No pude capturar el CSV de membresías tras clickear Exportar. " +
        `candidateUrls=[${uniqueUrls.slice(0, 8).join(" , ")}] · diag=${diag}. ` +
        "Revisar logs [fitune:memberships] y ajustar el mecanismo de captura " +
        "(probable: el export es un blob client-side → habría que usar la " +
        "downloads API de Browserbase)."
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

/** Diag rico del estado de la página (para diagnosticar la 1ª corrida). */
async function richDiag(page: Page): Promise<string> {
  try {
    const main = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      bodyText: (document.body?.innerText || "").slice(0, 600),
      buttons: Array.from(document.querySelectorAll('button, a, [role="button"]'))
        .map((b) => (b.textContent || "").replace(/\s+/g, " ").trim())
        .filter((t) => t && t.length < 30)
        .slice(0, 30),
      tables: document.querySelectorAll("table").length,
    }));
    return JSON.stringify(main);
  } catch (e) {
    return `richDiag falló: ${String(e)}`;
  }
}
