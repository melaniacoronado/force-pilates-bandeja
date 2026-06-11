/**
 * sync-credits.ts
 * Lee los CRÉDITOS RESTANTES reales de cada membresía activa desde FitTune y
 * actualiza `memberships.sesiones_usadas` para que "sesiones restantes" en
 * /clientes refleje la realidad (incluyendo reservas hechas directo en FitTune
 * por Wellhub/TotalPass/app, que la bandeja nunca ve).
 *
 * Decisión con Mel (2026-06-11): FitTune es la FUENTE DE VERDAD de créditos.
 *   - Su contador ya refleja TODAS las reservas (también las que la bandeja
 *     registra vía registrarReserva, que decrementan en FitTune), así que
 *     sobrescribir sesiones_usadas con el dato real NO duplica conteos.
 *   - Por eso acá SÍ tocamos sesiones_usadas (el sync de membresías nunca lo
 *     hace). Este es el único lugar que lo reconcilia contra FitTune.
 *
 * Cómo se lee (confirmado con screenshot de Mel, cliente 763628):
 *   URL: /admin/app/clients/{fitune_id}/edit
 *   Tab "Membresías" → ciclo "Activo" → "Créditos restantes: X de Y créditos
 *   restantes". También la card de contacto (arriba-izq) muestra "· N créditos"
 *   (agregado del cliente). Preferimos "X de Y restantes"; fallback al agregado.
 *
 * Costo / 60s de Vercel: cada cliente requiere una navegación (lento en
 * Browserbase). Procesamos las membresías con `credits_synced_at` más viejo
 * primero (nulls primero) hasta agotar un deadline interno; el cursor rota, así
 * que en 1-2 corridas se cubren todas. Force tiene ~18-20 activas → suele caber
 * en una sola corrida.
 */

import type { Page } from "playwright-core";
import { getAuthenticatedContext } from "./browser";
import { assertFituneSessionOnPage } from "./auth";
import { gotoWithRetry } from "./nav";
import { createServiceClient } from "@/lib/supabase/server";

const BASE = "https://admin.fitune.io/admin";

/**
 * Cuántos clientes procesar por corrida. FIJO en 4 (decisión de Mel 2026-06-11):
 * en SERIE, 4 clientes (~8s c/u ≈ 32s) caben cómodos bajo 60s sin trabarse. El
 * resto rota por `credits_synced_at` (los más viejos primero) en las siguientes
 * corridas. Override por env si algún día se quiere más.
 */
const MAX_PER_RUN = Number.parseInt(process.env.FITUNE_CREDITS_MAX ?? "4", 10);

/** Deadline SUAVE: los workers dejan de tomar clientes nuevos a los ~46s. */
const DEADLINE_MS = Number.parseInt(process.env.FITUNE_CREDITS_DEADLINE_MS ?? "46000", 10);

/**
 * Deadline DURO (wall-clock del pool): aunque un worker quede colgado dentro de
 * una navegación, a los ~48s cortamos y devolvemos lo parcial (lo ya escrito en
 * BD se queda; el resto rota a la próxima corrida). Evita el "Task timed out
 * after 60 seconds" de Vercel Hobby.
 */
const HARD_DEADLINE_MS = Number.parseInt(
  process.env.FITUNE_CREDITS_HARD_DEADLINE_MS ?? "48000",
  10
);


export interface CreditsSyncResult {
  seen: number; // membresías activas candidatas (en BD)
  visited: number; // clientes a los que sí navegamos esta corrida
  updated: number; // membresías cuyo sesiones_usadas cambió
  unchanged: number; // leídas pero ya estaban al día
  skipped: number; // no se pudo leer / ambiguo / sin fitune_id
  remaining: number; // candidatas que NO alcanzamos a visitar (rotan a la próxima)
  detail: string;
  changedNames: string[]; // "Cliente — Paquete (Y→Z restantes)" de las que cambiaron
}

// ─── Tipos internos ─────────────────────────────────────────────────────────

interface ActiveMembershipRow {
  id: string;
  client_id: string;
  paquete: string;
  sesiones_totales: number | null;
  sesiones_usadas: number;
  credits_synced_at: string | null;
  fitune_id: string;
  nombre: string;
  apellido: string;
}

/** Lo que logramos leer de la página de un cliente. */
interface CreditReading {
  /** Pares "X de Y créditos restantes" encontrados (X=restantes, Y=totales). */
  pairs: Array<{ remaining: number; total: number }>;
  /** Agregado "· N créditos" de la card de contacto (suma del cliente). */
  aggregate: number | null;
  /** innerText recortado para diagnóstico cuando no se pudo leer. */
  sample: string;
}

// ─── Lectura de créditos en la página ───────────────────────────────────────

/**
 * Navega a la página del cliente, abre el tab Membresías (best-effort) y extrae
 * los créditos restantes. No lanza si algo falla — devuelve lo que pudo leer.
 */
async function readClientCredits(
  page: Page,
  fituneId: string
): Promise<CreditReading> {
  const url = `${BASE}/app/clients/${fituneId}/edit`;
  // Reintento si el SPA redirige a su página default (browser frío en Steel).
  // Timeout corto + 2 intentos: una navegación colgada NO debe comerse los 60s
  // (el pool tiene además un deadline duro que devuelve lo parcial).
  await gotoWithRetry(page, url, `/clients/${fituneId}`, {
    label: "sync:credits",
    attempts: 2,
    timeoutMs: 18_000,
  });
  // Abrir el tab "Membresías" para forzar la carga del detalle del ciclo.
  // OJO: el sidebar también tiene un item "Membresías" → hay que clickear el
  // TAB, no el menú. Lo acotamos a un elemento cercano a las otras pestañas
  // ("Facturas"/"Detalles") y, si no, lo dejamos pasar (la card de contacto ya
  // suele traer el agregado de créditos sin abrir el tab).
  try {
    // Excluimos <a> (los del sidebar suelen ser links que navegan fuera).
    const tab = page
      .locator('div[role="tab"], button, li, span, p')
      .filter({ hasText: /^\s*Membresías\s*$/ });
    const count = await tab.count();
    if (count > 0) {
      await tab.last().click({ timeout: 4_000 });
    }
  } catch {
    // best-effort: seguimos con lo que haya en la card de contacto.
  }

  // Guard: si el click nos sacó del perfil del cliente (clickeó el "Membresías"
  // del sidebar, que navega a la lista global), regresamos al perfil.
  if (!page.url().includes(`/clients/${fituneId}`)) {
    await gotoWithRetry(page, url, `/clients/${fituneId}`, {
      label: "sync:credits",
      attempts: 1,
      timeoutMs: 18_000,
    });
  }

  // Esperar a que aparezca el dato de créditos antes de leer (evita lecturas
  // vacías por leer demasiado pronto). Resuelve con el par del ciclo ("X de Y
  // restantes") O con el agregado de la card ("· N créditos") — lo que llegue
  // primero. Si nada aparece en 5s, leemos lo que haya y, si vacío, se reintenta.
  await page
    .waitForFunction(
      () => {
        const t = document.body.innerText || "";
        return (
          /\d+\s+de\s+\d+\s+cr[ée]ditos?\s+restantes?/i.test(t) ||
          /[·\-–]\s*\d+\s+cr[ée]ditos/i.test(t)
        );
      },
      { timeout: 5_000 }
    )
    .catch(() => {});

  const reading = await page.evaluate(() => {
    const text = (document.body.innerText || "").replace(/ /g, " ");

    // "X de Y créditos restantes" (preferido; viene del detalle del ciclo).
    const pairs: Array<{ remaining: number; total: number }> = [];
    const pairRe = /(\d+)\s+de\s+(\d+)\s+cr[ée]ditos?\s+restantes?/gi;
    let m: RegExpExecArray | null;
    while ((m = pairRe.exec(text)) !== null) {
      pairs.push({ remaining: Number(m[1]), total: Number(m[2]) });
    }

    // Agregado de la card de contacto: "· N créditos" / "- N créditos".
    // Evitamos capturar "N créditos restantes" (eso ya es el par de arriba) y
    // "Pago de una vez • 1 Mes • N créditos •" (ese es el TOTAL del paquete).
    let aggregate: number | null = null;
    const aggRe = /(\d+)\s+cr[ée]ditos(?!\s+restantes)/gi;
    const aggMatches: number[] = [];
    let a: RegExpExecArray | null;
    while ((a = aggRe.exec(text)) !== null) aggMatches.push(Number(a[1]));
    // El agregado de la card aparece muy arriba (cerca del email). Tomamos el
    // PRIMERO como heurística de "card de contacto".
    if (aggMatches.length > 0) aggregate = aggMatches[0];

    return {
      pairs,
      aggregate,
      sample: text.slice(0, 600),
    };
  });

  return reading as CreditReading;
}

/**
 * Decide cuántos créditos restantes corresponden a una membresía local concreta
 * a partir de lo leído en la página. Devuelve null si no se puede determinar con
 * seguridad (mejor no tocar que meter un número equivocado).
 */
function resolveRemainingFor(
  membership: { sesiones_totales: number },
  reading: CreditReading,
  membershipsOfClient: number
): number | null {
  const total = membership.sesiones_totales;

  // 1) Par cuyo TOTAL coincide con el del paquete local → el más confiable.
  const byTotal = reading.pairs.filter((p) => p.total === total);
  if (byTotal.length === 1) return clamp(byTotal[0].remaining, 0, total);

  // 2) Cliente con UNA sola membresía activa: cualquier señal única sirve.
  if (membershipsOfClient === 1) {
    if (reading.pairs.length === 1) {
      return clamp(reading.pairs[0].remaining, 0, total);
    }
    if (reading.aggregate != null) {
      return clamp(reading.aggregate, 0, total);
    }
  }

  // 3) Ambiguo (varias membresías y varios pares sin match claro) → no tocar.
  return null;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

// ─── Core ───────────────────────────────────────────────────────────────────

export async function syncCreditsFromFitune(
  opts: { since?: string } = {}
): Promise<CreditsSyncResult> {
  const supabase = createServiceClient();

  // 1. Set de clientes con MEMBRESÍA ACTIVA — MISMA definición que /clientes:
  //    la vista `clients_with_active_package` (no vencida + créditos sin agotar).
  //    La vista ya elige UNA membresía activa por cliente, así que cada fila es
  //    un cliente distinto (no hay que agrupar). Excluimos Ilimitado (sin
  //    créditos que descontar) y clientes sin fitune_id (no se pueden consultar).
  const { data: activos, error: vErr } = await supabase
    .from("clients_with_active_package")
    .select("membership_id, fitune_id, nombre, apellido")
    .not("membership_id", "is", null)
    .not("fitune_id", "is", null)
    .neq("paquete_activo", "Ilimitado");
  if (vErr)
    throw new Error(`Error leyendo clientes con membresía activa: ${vErr.message}`);

  const activeById = new Map<
    string,
    { fitune_id: string; nombre: string; apellido: string }
  >();
  for (const a of (activos ?? []) as Array<Record<string, unknown>>) {
    const mid = a.membership_id as string | null;
    const fid = a.fitune_id as string | null;
    if (!mid || !fid) continue;
    activeById.set(mid, {
      fitune_id: fid,
      nombre: (a.nombre as string) ?? "",
      apellido: (a.apellido as string) ?? "",
    });
  }
  const membershipIds = Array.from(activeById.keys());

  // 2. Traer las membresías que NO se hayan sincronizado DESDE el inicio de esta
  //    RONDA (`since`, lo pasa el botón). Orden: las menos recientes primero
  //    (nulls primero). Así el auto-encadenado termina cuando ya pasó por todos
  //    (todos quedan con credits_synced_at >= since), y un re-pico (ronda nueva,
  //    since = ahora) vuelve a refrescar a TODOS.
  const cutoffIso = opts.since ?? new Date().toISOString();
  const rows: ActiveMembershipRow[] = [];
  if (membershipIds.length > 0) {
    const { data, error } = await supabase
      .from("memberships")
      .select(
        "id, client_id, paquete, sesiones_totales, sesiones_usadas, credits_synced_at"
      )
      .in("id", membershipIds)
      .not("sesiones_totales", "is", null)
      .or(`credits_synced_at.is.null,credits_synced_at.lt.${cutoffIso}`)
      .order("credits_synced_at", { ascending: true, nullsFirst: true });
    if (error) throw new Error(`Error leyendo membresías activas: ${error.message}`);
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      const info = activeById.get(r.id as string);
      if (!info) continue;
      rows.push({
        id: r.id as string,
        client_id: r.client_id as string,
        paquete: r.paquete as string,
        sesiones_totales: r.sesiones_totales as number | null,
        sesiones_usadas: (r.sesiones_usadas as number) ?? 0,
        credits_synced_at: (r.credits_synced_at as string | null) ?? null,
        fitune_id: info.fitune_id,
        nombre: info.nombre,
        apellido: info.apellido,
      });
    }
  }

  const seen = rows.length;

  // 3. Abrir UNA sesión de Steel y recorrer clientes EN PARALELO (varias pestañas
  //    en la MISMA sesión — comparten las cookies/Cloudflare ya resueltos) hasta
  //    el deadline. Cada fila = un cliente con su membresía activa (la vista da 1
  //    por cliente). El paralelismo es lo que hace que quepan TODOS en una sola
  //    corrida de 60s (antes, en serie, ~3-5s/cliente no alcanzaba para ~20).
  // SERIAL por default (1): las navegaciones concurrentes trababan el browser de
  // Steel (confirmado por Mel en el session viewer). En serie es estable; con
  // MAX_PER_RUN=4 caben de sobra en 60s. Override por env si se quiere paralelo.
  const CONCURRENCY = Math.max(
    1,
    Number.parseInt(process.env.FITUNE_CREDITS_CONCURRENCY ?? "1", 10)
  );

  let browser: Awaited<ReturnType<typeof getAuthenticatedContext>>["browser"] | null = null;
  let updated = 0;
  let unchanged = 0;
  let skipped = 0;
  let visited = 0;
  const changedNames: string[] = [];
  const nowIso = new Date().toISOString();
  const started = Date.now();
  const skipReasons: Record<string, number> = {};
  const bump = (k: string) => (skipReasons[k] = (skipReasons[k] ?? 0) + 1);

  const limit = Math.min(rows.length, MAX_PER_RUN);
  let cursor = 0; // siguiente índice a tomar (compartido entre workers)
  let attempted = 0; // filas que sí empezamos a procesar (para `remaining`)
  let assertDone = false; // la validación de sesión se hace UNA vez
  let fatal: unknown = null; // si la sesión expiró, abortamos todo el pool
  let stop = false; // el deadline duro lo prende para frenar a los workers

  /** Procesa un cliente en la pestaña dada. Muta los contadores compartidos. */
  async function processOne(
    m: ActiveMembershipRow,
    page: Page
  ): Promise<void> {
    let reading: CreditReading;
    try {
      reading = await readClientCredits(page, m.fitune_id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`[sync:credits] no pude leer cliente ${m.fitune_id}: ${msg}`);
      // No marcamos credits_synced_at → se reintenta en la próxima corrida.
      skipped++;
      bump("lecturaFallo");
      return;
    }

    // Validar sesión UNA sola vez (el primer lector). Si expiró → abortar pool.
    if (!assertDone) {
      assertDone = true;
      try {
        await assertFituneSessionOnPage(page);
      } catch (e) {
        fatal = e;
        return;
      }
    }
    visited++;

    const name = `${m.nombre} ${m.apellido}`.trim();
    console.log(
      `[sync:credits] ${name} (${m.fitune_id}) → pares=${JSON.stringify(
        reading.pairs
      )} agregado=${reading.aggregate ?? "—"}`
    );

    const total = m.sesiones_totales;
    if (total == null) {
      skipped++;
      bump("ilimitado");
      return;
    }

    // Lectura VACÍA (no apareció ni el par ni el agregado) = la página no alcanzó
    // a renderizar el dato. Es transitorio → NO marcamos credits_synced_at para
    // que se reintente en la próxima corrida (no lo damos por "ya sincronizado").
    if (reading.pairs.length === 0 && reading.aggregate == null) {
      skipped++;
      bump("lecturaVacia");
      return;
    }

    // Cada cliente tiene UNA membresía activa (la vista), así que pasamos 1.
    const remainingCredits = resolveRemainingFor(
      { sesiones_totales: total },
      reading,
      1
    );
    if (remainingCredits == null) {
      skipped++;
      bump("ambiguo");
      // Hubo datos pero no resolvió (estructural) — marcamos para no reintentar
      // en vano. (La lectura vacía sí se reintenta, arriba.)
      await supabase
        .from("memberships")
        .update({ credits_synced_at: nowIso })
        .eq("id", m.id);
      return;
    }

    const newUsadas = clamp(total - remainingCredits, 0, total);
    const patch: Record<string, unknown> = { credits_synced_at: nowIso };
    if (newUsadas !== m.sesiones_usadas) patch.sesiones_usadas = newUsadas;
    const { error: upErr } = await supabase
      .from("memberships")
      .update(patch)
      .eq("id", m.id);
    if (upErr) {
      skipped++;
      bump("updateFallo");
      return;
    }
    if (newUsadas !== m.sesiones_usadas) {
      const before = total - m.sesiones_usadas;
      updated++;
      changedNames.push(
        `${name} — ${m.paquete} (${before}→${remainingCredits} restantes)`
      );
    } else {
      unchanged++;
    }
  }

  /** Un worker jala índices del cursor compartido hasta agotar/deadline/fatal. */
  async function worker(page: Page): Promise<void> {
    while (!fatal && !stop) {
      if (Date.now() - started > DEADLINE_MS) return;
      const i = cursor++;
      if (i >= limit) return;
      attempted++;
      await processOne(rows[i], page);
    }
  }

  try {
    const ctx = await getAuthenticatedContext();
    browser = ctx.browser;

    const poolSize = Math.min(CONCURRENCY, Math.max(1, limit));
    const pages = await Promise.all(
      Array.from({ length: poolSize }, () => ctx.context.newPage())
    );

    // Corremos el pool contra un DEADLINE DURO: si los workers no terminan en
    // HARD_DEADLINE_MS (porque alguno se colgó en una navegación), cortamos y
    // devolvemos lo parcial — lo ya escrito en BD se queda, el resto rota.
    const poolDone = Promise.all(
      pages.map((p) => worker(p).catch(() => undefined))
    );
    let timedOut = false;
    await Promise.race([
      poolDone,
      new Promise<void>((resolve) =>
        setTimeout(() => {
          stop = true;
          timedOut = true;
          resolve();
        }, HARD_DEADLINE_MS)
      ),
    ]);
    if (timedOut) {
      console.warn(
        `[sync:credits] deadline duro (${HARD_DEADLINE_MS}ms) — devuelvo parcial; el resto rota a la próxima corrida`
      );
    }

    // Si algún worker detectó sesión expirada, propagamos (push accionable).
    if (fatal) throw fatal;
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }

  const remaining = Math.max(0, rows.length - attempted);
  const detail =
    `stale=${seen} (por refrescar) · conc=${CONCURRENCY} · ` +
    `visitados=${visited}, updated=${updated}, unchanged=${unchanged}, ` +
    `skipped=${skipped} ${JSON.stringify(skipReasons)} · ` +
    `pendientes=${remaining}`;

  return {
    seen,
    visited,
    updated,
    unchanged,
    skipped,
    remaining,
    detail,
    changedNames: changedNames.slice(0, 30),
  };
}
