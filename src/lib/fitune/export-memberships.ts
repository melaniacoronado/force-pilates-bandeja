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
 * Estrategia de captura (capas, con diagnóstico agresivo para la 1ª corrida):
 *   1. Capturar la RESPONSE de red cuyo body parezca el CSV (header con
 *      "Contacto" + "Ganancia"/"Membresía"). Cubre exports vía XHR/fetch.
 *   2. Si capturamos la URL del request de export → re-fetch in-page con
 *      credentials (cookies de FitTune) y validar la firma del CSV.
 *   3. (DEV/local) evento `download` → createReadStream.
 *   4. Si todo falla → throw con diag rico (para ajustar selectores/mecanismo).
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

    // Dar tiempo a que el export dispare la red / download.
    await page.waitForTimeout(3_500);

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
