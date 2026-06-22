/**
 * sync-memberships.ts
 * Toma el CSV del reporte "Membresías y packs" de FitTune
 *   (/admin/app/custom-reports/memberships-and-packs → API de embed de Metabase;
 *    ver export-memberships.ts)
 * y refleja las membresías ACTIVAS en la tabla `memberships` de Supabase.
 *
 * ⚠️ 2026-06-21: FitTune migró el reporte a Metabase embebido. Cambió el formato
 * del CSV (los maneja este parser):
 *   · Estado ahora es "Activo"/"Cancelado" (antes "Activa"/"Cancelada").
 *   · Las fechas vienen en formato largo español ("Miércoles, 17 de Junio de 2026
 *     9:17 AM") en "Inicio del último ciclo" / "Finalización del último ciclo",
 *     no DD/MM/YYYY ni "Fecha de inicio".
 *   · Método de pago incluye "Stripe" (= tarjeta) y "Transferencia Bancaria".
 *
 * Decisiones con Mel (2026-06-09):
 *  - Alcance: SOLO filas con Estado="Activo"/"Activa" (las canceladas son
 *    historial con precios viejos inconsistentes y no aparecerían como activas).
 *  - El reporte casi nunca trae el nombre del paquete (137/168 vienen como "-")
 *    ni el conteo de sesiones, así que DEDUCIMOS:
 *      · paquete  ← por el precio (columna "Ganancia") vía PACKAGE_PRICES inverso;
 *                   si la columna "Membresía" trae un nombre válido, ese gana.
 *      · sesiones_totales ← por el paquete (sesionesFromPaquete).
 *    Precio y método de pago SÍ vienen del reporte (Ganancia / Método de pago).
 *  - Matching de cliente: SOLO por nombre (el reporte no trae email ni fitune_id).
 *    Se matchea contra clientes YA existentes; no se crean clientes nuevos acá
 *    (de eso se encarga el sync de clientes, que corre antes en el mismo botón).
 *  - Dedup: (client_id + paquete + fecha_inicio). NO destructivo: nunca borra
 *    membresías locales; solo inserta nuevas y actualiza campos cambiados.
 *    `synced_at` marca las filas tocadas por el sync (las de la bandeja quedan NULL).
 */

import { createServiceClient } from "@/lib/supabase/server";
import { parseCsvObjects, parseCsvHeaders } from "@/lib/csv";
import {
  PACKAGE_PRICES,
  normalizePackageName,
  type Package,
  type PaymentMethod,
} from "@/lib/catalog";
import { sesionesFromPaquete } from "@/lib/sesiones";

export interface MembershipsSyncResult {
  seen: number; // filas de datos en el CSV
  active: number; // filas con Estado=Activa
  inserted: number;
  updated: number;
  skipped: number; // sin match de cliente, sin paquete deducible, sin precio, etc.
  detail: string; // diagnóstico (headers + conteos de skip por razón)
  newNames: string[]; // "Cliente — Paquete" de las membresías nuevas (resumen UI)
}

// ─── Normalización de texto ──────────────────────────────────────────────────

function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Quita caracteres de control (incl. NUL) que Postgres rechaza en columnas text. */
function stripControl(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]/g, "");
}

function normHeader(h: string): string {
  return stripAccents(h).toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Normaliza un nombre para comparar: sin acentos, minúsculas, espacios colapsados. */
function normName(s: string): string {
  return stripAccents(s).toLowerCase().replace(/\s+/g, " ").trim();
}

// ─── Detección de columnas (tolerante a cambios de FitTune) ───────────────────

interface ColumnMap {
  contacto?: string; // nombre del cliente
  membresia?: string; // nombre del paquete (a veces "-")
  ganancia?: string; // precio
  metodo?: string; // método de pago
  estado?: string; // Activa / Cancelada
  fechaInicio?: string; // fecha de inicio del último ciclo
  fechaFin?: string; // fecha de fin del último ciclo
  compradoPor?: string; // email del comprador (a veces N/A) — solo informativo
}

function detectColumns(headers: string[]): ColumnMap {
  const map: ColumnMap = {};
  for (const h of headers) {
    const n = normHeader(h);
    if (!n) continue;

    if (!map.contacto && (n === "contacto" || n.includes("contacto"))) {
      map.contacto = h;
      continue;
    }
    if (!map.membresia && (n === "membresia" || n.includes("membresia"))) {
      map.membresia = h;
      continue;
    }
    if (
      !map.ganancia &&
      (n.includes("ganancia") || n.includes("ingreso") || n.includes("monto") ||
        n.includes("precio") || n.includes("importe") || n.includes("total"))
    ) {
      map.ganancia = h;
      continue;
    }
    // "Método de pago" — chequear antes que "Origen de pago" para no confundir.
    if (!map.metodo && (n.includes("metododepago") || n === "metodo" ||
      (n.includes("metodo") && n.includes("pago")))) {
      map.metodo = h;
      continue;
    }
    if (!map.estado && n === "estado") {
      map.estado = h;
      continue;
    }
    // "Inicio del último ciclo" (formato nuevo) o "Fecha de inicio…" (formato
    // viejo). Preferida sobre "Fecha de compra" (que NO trae "inicio").
    if (!map.fechaInicio && n.includes("inicio")) {
      map.fechaInicio = h;
      continue;
    }
    // "Finalización del último ciclo" (nuevo) o "Fecha de fin…" (viejo).
    if (!map.fechaFin && (n.includes("finaliz") || (n.includes("fecha") && n.includes("fin")))) {
      map.fechaFin = h;
      continue;
    }
    if (
      !map.compradoPor &&
      (n.includes("compradopor") || n.includes("compradpor"))
    ) {
      map.compradoPor = h;
      continue;
    }
  }
  return map;
}

// ─── Mapeos de valores ────────────────────────────────────────────────────────

/** Mapa inverso precio → paquete (precios actuales, únicos entre sí). */
const PRICE_TO_PACKAGE: ReadonlyMap<number, Package> = new Map(
  (Object.entries(PACKAGE_PRICES) as Array<[Package, number]>).map(
    ([pkg, price]) => [price, pkg]
  )
);

/** "$1,800" / "$150" / "N/A" → número o null. */
function parsePrice(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Mapea el texto del método de pago de FitTune al enum payment_method. */
function mapPaymentMethod(raw: string | undefined): PaymentMethod {
  const n = raw ? normName(raw) : "";
  // "Stripe" = procesador de tarjeta (el más común en el reporte nuevo).
  if (n.includes("tarjeta") || n.includes("stripe")) return "Tarjeta";
  if (n.includes("transferencia")) return "Transferencia"; // "Transferencia Bancaria"
  if (n.includes("efectivo")) return "Efectivo";
  // "Gratis"/"PayPal" u otros raros — fallback neutro.
  return "Efectivo";
}

/** Determina el paquete: nombre explícito si es válido, si no, por precio. */
function resolvePackage(
  membresiaRaw: string | undefined,
  precio: number | null
): Package | null {
  const fromName = normalizePackageName(membresiaRaw ?? "");
  if (fromName) return fromName;
  if (precio != null) {
    const fromPrice = PRICE_TO_PACKAGE.get(precio);
    if (fromPrice) return fromPrice;
  }
  return null;
}

/** "08/06/2026" (DD/MM/YYYY) → "2026-06-08". Devuelve null si no parsea. */
function parseDateDMY(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [, d, mo, y] = m;
  const dd = d.padStart(2, "0");
  const mm = mo.padStart(2, "0");
  // Validación básica de rango.
  if (Number(mm) < 1 || Number(mm) > 12 || Number(dd) < 1 || Number(dd) > 31)
    return null;
  return `${y}-${mm}-${dd}`;
}

/** Meses en español (sin acentos, minúsculas) → número de mes. */
const ES_MONTHS: Record<string, number> = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6,
  julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10,
  noviembre: 11, diciembre: 12,
};

/**
 * Formato largo del reporte nuevo (Metabase):
 *   "Miércoles, 17 de Junio de 2026 9:17 AM" → "2026-06-17".
 * Tolerante al día de la semana, la hora, AM/PM y acentos. null si no parsea.
 */
function parseDateLongEs(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = stripAccents(raw).toLowerCase();
  const m = s.match(/(\d{1,2})\s+de\s+([a-z]+)\s+de\s+(\d{4})/);
  if (!m) return null;
  const [, d, monthName, y] = m;
  const mo = ES_MONTHS[monthName];
  if (!mo) return null;
  const dd = d.padStart(2, "0");
  const mm = String(mo).padStart(2, "0");
  if (Number(dd) < 1 || Number(dd) > 31) return null;
  return `${y}-${mm}-${dd}`;
}

/** Parsea una fecha de membresía probando formato largo (nuevo) y DD/MM/YYYY (viejo). */
function parseMembershipDate(raw: string | undefined): string | null {
  return parseDateLongEs(raw) ?? parseDateDMY(raw);
}

const isNA = (v: string | undefined) =>
  !v || normName(v) === "n/a" || normName(v) === "-";

// ─── Tipos internos ────────────────────────────────────────────────────────────

interface ActiveMembership {
  contactoName: string;
  paquete: Package;
  precio: number;
  metodo: PaymentMethod;
  sesionesTotales: number | null;
  fechaInicio: string;
  fechaFin: string | null;
}

interface ExistingClient {
  id: string;
  nombre: string;
  apellido: string;
}

interface ExistingMembership {
  id: string;
  client_id: string;
  paquete: string;
  precio: number;
  metodo_pago: string;
  sesiones_totales: number | null;
  fecha_inicio: string;
  fecha_fin: string;
}

// ─── Core ──────────────────────────────────────────────────────────────────────

export async function syncMembershipsFromCsv(
  csvText: string
): Promise<MembershipsSyncResult> {
  const supabase = createServiceClient();

  const objects = parseCsvObjects(csvText);
  const seen = objects.length;
  const headers = seen ? Object.keys(objects[0]) : parseCsvHeaders(csvText);
  const cols = detectColumns(headers);

  // Contadores de skip por razón, para el detail (diagnóstico accionable).
  const skipReasons = {
    noActiva: 0,
    sinPaquete: 0,
    sinPrecio: 0,
    sinFechaInicio: 0,
    sinContacto: 0,
    clienteNoEncontrado: 0,
    clienteAmbiguo: 0,
  };

  const baseDetail =
    `headers=[${headers.join(" | ")}] → ` +
    `contacto=${cols.contacto ?? "—"}, membresia=${cols.membresia ?? "—"}, ` +
    `ganancia=${cols.ganancia ?? "—"}, metodo=${cols.metodo ?? "—"}, ` +
    `estado=${cols.estado ?? "—"}, inicio=${cols.fechaInicio ?? "—"}, ` +
    `fin=${cols.fechaFin ?? "—"}`;

  if (!cols.contacto || !cols.estado || !cols.ganancia) {
    throw new Error(
      `Faltan columnas clave en el CSV de membresías (contacto/estado/ganancia). ${baseDetail}`
    );
  }

  // 1. Filtrar a Activas + normalizar.
  let active = 0;
  const parsed: ActiveMembership[] = [];
  for (const obj of objects) {
    const estado = normName(obj[cols.estado] ?? "");
    // Reporte nuevo: "Activo"; reporte viejo: "Activa". Aceptamos ambos.
    if (!estado.startsWith("activ")) {
      skipReasons.noActiva++;
      continue;
    }
    active++;

    const contactoName = stripControl((obj[cols.contacto] ?? "").trim());
    if (!contactoName || isNA(contactoName)) {
      skipReasons.sinContacto++;
      continue;
    }

    const precio = parsePrice(obj[cols.ganancia]);
    if (precio == null) {
      skipReasons.sinPrecio++;
      continue;
    }

    const paquete = resolvePackage(
      cols.membresia ? obj[cols.membresia] : undefined,
      precio
    );
    if (!paquete) {
      skipReasons.sinPaquete++;
      continue;
    }

    const fechaInicio = parseMembershipDate(
      cols.fechaInicio ? obj[cols.fechaInicio] : undefined
    );
    if (!fechaInicio) {
      skipReasons.sinFechaInicio++;
      continue;
    }
    const fechaFin = parseMembershipDate(
      cols.fechaFin ? obj[cols.fechaFin] : undefined
    );

    parsed.push({
      contactoName,
      paquete,
      precio,
      metodo: mapPaymentMethod(cols.metodo ? obj[cols.metodo] : undefined),
      sesionesTotales: sesionesFromPaquete(paquete),
      fechaInicio,
      fechaFin,
    });
  }

  // 2. Cargar clientes existentes para matchear por nombre.
  const clients: ExistingClient[] = [];
  {
    const pageSize = 1000;
    let from = 0;
    for (;;) {
      const { data, error } = await supabase
        .from("clients")
        .select("id, nombre, apellido")
        .range(from, from + pageSize - 1);
      if (error) throw new Error(`Error leyendo clients: ${error.message}`);
      if (!data || data.length === 0) break;
      clients.push(...(data as ExistingClient[]));
      if (data.length < pageSize) break;
      from += pageSize;
    }
  }

  // Índice nombre normalizado → lista de clientes (para detectar ambigüedad).
  const byName = new Map<string, ExistingClient[]>();
  for (const c of clients) {
    const full = normName(`${c.nombre} ${c.apellido}`.trim());
    if (!full) continue;
    const arr = byName.get(full) ?? [];
    arr.push(c);
    byName.set(full, arr);
  }

  /** Resuelve el contacto del reporte a un cliente local por nombre exacto
   *  normalizado. null = no encontrado; "AMBIGUOUS" = varios con ese nombre. */
  function matchClient(name: string): ExistingClient | null | "AMBIGUOUS" {
    const key = normName(name);
    const exact = byName.get(key);
    if (exact && exact.length === 1) return exact[0];
    if (exact && exact.length > 1) return "AMBIGUOUS";
    return null;
  }

  // 3. Resolver cliente + dedupe del CSV por (client_id|paquete|fecha_inicio).
  const wanted = new Map<
    string,
    ActiveMembership & { clientId: string }
  >();
  for (const m of parsed) {
    const match = matchClient(m.contactoName);
    if (match === "AMBIGUOUS") {
      skipReasons.clienteAmbiguo++;
      continue;
    }
    if (!match) {
      skipReasons.clienteNoEncontrado++;
      continue;
    }
    const key = `${match.id}|${m.paquete}|${m.fechaInicio}`;
    wanted.set(key, { ...m, clientId: match.id });
  }

  // 4. Cargar membresías existentes de los clientes involucrados (para dedup/diff).
  const clientIds = Array.from(new Set(Array.from(wanted.values()).map((m) => m.clientId)));
  const existing: ExistingMembership[] = [];
  for (let i = 0; i < clientIds.length; i += 200) {
    const chunk = clientIds.slice(i, i + 200);
    const { data, error } = await supabase
      .from("memberships")
      .select(
        "id, client_id, paquete, precio, metodo_pago, sesiones_totales, fecha_inicio, fecha_fin"
      )
      .in("client_id", chunk);
    if (error) throw new Error(`Error leyendo memberships: ${error.message}`);
    if (data) existing.push(...(data as ExistingMembership[]));
  }
  const existingByKey = new Map<string, ExistingMembership>();
  for (const e of existing) {
    existingByKey.set(`${e.client_id}|${e.paquete}|${e.fecha_inicio}`, e);
  }

  // 5. Insertar nuevas / actualizar cambiadas.
  const nowIso = new Date().toISOString();
  const toInsert: Array<Record<string, unknown>> = [];
  const toInsertNames: string[] = []; // paralelo a toInsert ("Cliente — Paquete")
  const toUpdate: Array<{ id: string; patch: Record<string, unknown> }> = [];
  let skipped =
    skipReasons.noActiva +
    skipReasons.sinPaquete +
    skipReasons.sinPrecio +
    skipReasons.sinFechaInicio +
    skipReasons.sinContacto +
    skipReasons.clienteNoEncontrado +
    skipReasons.clienteAmbiguo;

  for (const [key, m] of Array.from(wanted.entries())) {
    const match = existingByKey.get(key);
    if (!match) {
      toInsert.push({
        client_id: m.clientId,
        paquete: m.paquete,
        precio: m.precio,
        metodo_pago: m.metodo,
        sesiones_totales: m.sesionesTotales,
        sesiones_usadas: 0,
        fecha_inicio: m.fechaInicio,
        fecha_fin: m.fechaFin ?? m.fechaInicio,
        synced_at: nowIso,
      });
      toInsertNames.push(`${m.contactoName} — ${m.paquete}`);
      continue;
    }
    // Diff: solo tocar campos cambiados. NUNCA tocar sesiones_usadas (la lleva
    // la bandeja al registrar reservas).
    const patch: Record<string, unknown> = {};
    if (Number(match.precio) !== m.precio) patch.precio = m.precio;
    if (match.metodo_pago !== m.metodo) patch.metodo_pago = m.metodo;
    if ((match.sesiones_totales ?? null) !== (m.sesionesTotales ?? null))
      patch.sesiones_totales = m.sesionesTotales;
    if (m.fechaFin && match.fecha_fin !== m.fechaFin) patch.fecha_fin = m.fechaFin;
    if (Object.keys(patch).length > 0) {
      patch.synced_at = nowIso;
      toUpdate.push({ id: match.id, patch });
    } else {
      skipped++; // ya estaba al día
    }
  }

  // Ejecutar inserts en chunks. Recolectamos los nombres de los que entran.
  let inserted = 0;
  const newNames: string[] = [];
  const CHUNK = 200;
  for (let i = 0; i < toInsert.length; i += CHUNK) {
    const chunk = toInsert.slice(i, i + CHUNK);
    const { error, count } = await supabase
      .from("memberships")
      .insert(chunk, { count: "exact" });
    if (error) {
      // Reintentar fila por fila para no perder el resto del chunk.
      for (let j = 0; j < chunk.length; j++) {
        const { error: e1 } = await supabase.from("memberships").insert(chunk[j]);
        if (!e1) {
          inserted++;
          newNames.push(toInsertNames[i + j]);
        } else skipped++;
      }
    } else {
      inserted += count ?? chunk.length;
      for (let j = 0; j < chunk.length; j++) newNames.push(toInsertNames[i + j]);
    }
  }

  // Ejecutar updates (uno por uno; son pocos en estado estable).
  let updated = 0;
  for (const u of toUpdate) {
    const { error } = await supabase
      .from("memberships")
      .update(u.patch)
      .eq("id", u.id);
    if (!error) updated++;
    else skipped++;
  }

  const detail = stripControl(
    `${baseDetail} · activas=${active} · skips{` +
      `noActiva:${skipReasons.noActiva}, sinPaquete:${skipReasons.sinPaquete}, ` +
      `sinPrecio:${skipReasons.sinPrecio}, sinFechaInicio:${skipReasons.sinFechaInicio}, ` +
      `sinContacto:${skipReasons.sinContacto}, clienteNoEncontrado:${skipReasons.clienteNoEncontrado}, ` +
      `clienteAmbiguo:${skipReasons.clienteAmbiguo}}`
  );

  return { seen, active, inserted, updated, skipped, detail, newNames: newNames.slice(0, 30) };
}
