/**
 * sync-clients.ts
 * Toma el CSV de contactos exportado de FitTune y lo refleja en la tabla
 * `clients` de Supabase.
 *
 * Diseño (decisiones con Mel, 2026-06-08):
 *  - Direccion: FitTune → app. NO toca FitTune.
 *  - Matching: por `fitune_id` primero, fallback por email (case-insensitive).
 *  - NO destructivo: nunca borra clientes locales que no estén en el export.
 *    Solo inserta nuevos y actualiza campos cambiados de los existentes.
 *  - Tolerante a headers: FitTune puede renombrar columnas entre versiones, así
 *    que detectamos columnas por coincidencia difusa del nombre del header.
 */

import { createServiceClient } from "@/lib/supabase/server";
import { parseCsvObjects, parseCsvHeaders } from "@/lib/csv";
import { originLabel } from "@/lib/catalog";

export interface ClientsSyncResult {
  seen: number; // filas de datos en el CSV
  inserted: number;
  updated: number;
  skipped: number; // sin email, o sin cambios
  detail: string; // diagnóstico (headers detectados) — se guarda en sync_runs
  newNames: string[]; // nombres de los clientes nuevos (para el resumen en la UI)
}

// ─── Normalización ──────────────────────────────────────────────────────────

function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** Quita caracteres de control (incl. NUL ) que Postgres no acepta en
 * columnas text ("unsupported Unicode escape sequence"). El scrape de Metabase
 * a veces mete un NUL en los nombres de columna. */
function stripControl(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]/g, "");
}

function normHeader(h: string): string {
  return stripAccents(h).toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Limpia un nombre: quita el token WELLHUB (FitTune lo prefija a veces) y
 * colapsa espacios. */
function cleanName(raw: string): string {
  return raw
    .replace(/\bwellhub\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ─── Detección de columnas ──────────────────────────────────────────────────

interface ColumnMap {
  fullName?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  fituneId?: string;
  creationDate?: string;
  origen?: string; // "Fuente principal" (FitTune/Wellhub/TotalPass)
}

/**
 * Mapea los headers reales del CSV a roles lógicos. Es deliberadamente
 * permisivo porque no controlamos los nombres exactos del export de FitTune.
 */
function detectColumns(headers: string[]): ColumnMap {
  const map: ColumnMap = {};

  for (const h of headers) {
    const n = normHeader(h);
    if (!n) continue;

    // ID de FitTune: el grid de Metabase lo expone como data-column-id=
    // "partners_customer_id" (→ normHeader "partnerscustomerid"). También
    // aceptamos variantes "id", "idcliente", "fituneid", etc.
    if (
      !map.fituneId &&
      (n === "id" ||
        n === "idcliente" ||
        n === "clienteid" ||
        n.includes("customerid") ||
        n.includes("fituneid") ||
        n.includes("idcontacto") ||
        n.includes("contactid"))
    ) {
      map.fituneId = h;
      continue;
    }

    // Fecha de creación (alta del contacto en FitTune) — distinta de "Fecha de
    // nacimiento". Solo "creación/alta" matchea; "nacimiento" NO contiene "creacion".
    if (
      !map.creationDate &&
      (n.includes("fechadecreacion") ||
        n.includes("creacion") ||
        n.includes("fechadealta") ||
        n === "alta")
    ) {
      map.creationDate = h;
      continue;
    }

    // Fuente principal (de dónde viene: FitTune/Wellhub/TotalPass).
    if (
      !map.origen &&
      (n === "fuenteprincipal" || n.includes("fuente") || n === "origen")
    ) {
      map.origen = h;
      continue;
    }

    // Email
    if (
      !map.email &&
      (n.includes("email") || n.includes("correo") || n.includes("mail"))
    ) {
      map.email = h;
      continue;
    }

    // Teléfono — FitTune usa data-column-id="Mobile" (inglés) en el grid.
    if (
      !map.phone &&
      (n.includes("telefono") ||
        n.includes("celular") ||
        n.includes("movil") ||
        n.includes("mobile") ||
        n.includes("phone") ||
        n.includes("whatsapp") ||
        n.includes("numero"))
    ) {
      map.phone = h;
      continue;
    }

    // Apellido(s) — chequear ANTES de nombre para no robarse "nombre" genérico.
    if (
      !map.lastName &&
      (n.includes("apellido") || n.includes("lastname") || n === "last")
    ) {
      map.lastName = h;
      continue;
    }

    // Nombre completo
    if (
      !map.fullName &&
      (n.includes("nombrecompleto") || n === "nombrecompleto" || n === "fullname")
    ) {
      map.fullName = h;
      continue;
    }

    // Nombre / first name
    if (
      !map.firstName &&
      (n === "nombre" || n.includes("firstname") || n === "first" || n === "name")
    ) {
      map.firstName = h;
      continue;
    }
  }

  return map;
}

/** Separa un nombre completo en {nombre, apellido}. Primer token = nombre. */
function splitFullName(full: string): { nombre: string; apellido: string } {
  const parts = cleanName(full).split(" ").filter(Boolean);
  if (parts.length === 0) return { nombre: "", apellido: "" };
  if (parts.length === 1) return { nombre: parts[0], apellido: "" };
  return { nombre: parts[0], apellido: parts.slice(1).join(" ") };
}

/** Meses en español → número (con y sin acentos, abreviados o completos). */
const SPANISH_MONTHS: Record<string, number> = {
  enero: 1, ene: 1,
  febrero: 2, feb: 2,
  marzo: 3, mar: 3,
  abril: 4, abr: 4,
  mayo: 5, may: 5,
  junio: 6, jun: 6,
  julio: 7, jul: 7,
  agosto: 8, ago: 8,
  septiembre: 9, setiembre: 9, sep: 9, sept: 9,
  octubre: 10, oct: 10,
  noviembre: 11, nov: 11,
  diciembre: 12, dic: 12,
};

/**
 * Parsea la "Fecha de creación" del CSV de Metabase ("Junio 9, 2026" cuando
 * "Keep the data formatted" está activo) → "YYYY-MM-DD". null si no parsea.
 * Tolera ISO ("2026-06-09") por si el formato viene crudo.
 */
function parseCreationDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  // ISO directo.
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  // "Junio 9, 2026" / "junio 9 2026" / "9 de junio de 2026".
  const m1 = s.match(/^([A-Za-zÁÉÍÓÚáéíóúñ]+)\s+(\d{1,2}),?\s+(\d{4})$/);
  const m2 = s.match(/^(\d{1,2})\s+de\s+([A-Za-zÁÉÍÓÚáéíóúñ]+)\s+de\s+(\d{4})$/i);
  let monthName: string, day: string, year: string;
  if (m1) {
    [, monthName, day, year] = m1;
  } else if (m2) {
    [, day, monthName, year] = m2;
  } else {
    return null;
  }
  const mon = SPANISH_MONTHS[stripAccents(monthName).toLowerCase()];
  if (!mon) return null;
  return `${year}-${String(mon).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

interface NormalizedRow {
  nombre: string;
  apellido: string;
  email: string; // lowercased
  telefono: string | null;
  fituneId: string | null;
  createdAt: string | null; // YYYY-MM-DD, fecha real de alta en FitTune
  origen: string | null; // FitTune/Wellhub/TotalPass (normalizado)
}

function normalizeRow(
  obj: Record<string, string>,
  cols: ColumnMap
): NormalizedRow | null {
  const email = (cols.email ? obj[cols.email] : "").trim().toLowerCase();
  if (!email) return null; // sin email no podemos insertar (unique + not null)

  let nombre = "";
  let apellido = "";
  if (cols.firstName) {
    nombre = cleanName(obj[cols.firstName] ?? "");
    apellido = cols.lastName ? cleanName(obj[cols.lastName] ?? "") : "";
    // Si "nombre" en realidad trae el nombre completo y no hay apellido aparte,
    // y contiene espacios, partir.
    if (!apellido && nombre.includes(" ")) {
      const s = splitFullName(nombre);
      nombre = s.nombre;
      apellido = s.apellido;
    }
  } else if (cols.fullName) {
    const s = splitFullName(obj[cols.fullName] ?? "");
    nombre = s.nombre;
    apellido = s.apellido;
  } else if (cols.lastName) {
    apellido = cleanName(obj[cols.lastName] ?? "");
  }

  if (!nombre && !apellido) {
    // Sin nombre usable: usar la parte local del email como nombre para no
    // dejar el campo vacío (clients.nombre es NOT NULL).
    nombre = email.split("@")[0];
  }

  const telefonoRaw = cols.phone ? (obj[cols.phone] ?? "").trim() : "";
  // Metabase formatea el ID numérico con coma de miles ("540,617"). Quitamos
  // comas y espacios para que matchee con el formato del seed ("540617").
  const fituneIdRaw = cols.fituneId
    ? (obj[cols.fituneId] ?? "").replace(/[\s,]/g, "").trim()
    : "";

  return {
    nombre: stripControl(nombre || email.split("@")[0]),
    apellido: stripControl(apellido),
    email: stripControl(email),
    telefono: telefonoRaw ? stripControl(telefonoRaw) : null,
    fituneId: fituneIdRaw ? stripControl(fituneIdRaw) : null,
    createdAt: parseCreationDate(cols.creationDate ? obj[cols.creationDate] : undefined),
    origen: originLabel(cols.origen ? obj[cols.origen] : undefined),
  };
}

// ─── Upsert ─────────────────────────────────────────────────────────────────

interface ExistingClient {
  id: string;
  nombre: string;
  apellido: string;
  email: string;
  telefono: string | null;
  fitune_id: string | null;
  created_at: string | null;
  origen: string | null;
}

const CHUNK = 200;

/**
 * Parsea el CSV y refleja los clientes en Supabase. Idempotente: correrlo dos
 * veces seguidas con el mismo CSV produce 0 inserts / 0 updates la segunda vez.
 */
export async function syncClientsFromCsv(
  csvText: string
): Promise<ClientsSyncResult> {
  const supabase = createServiceClient();

  const objects = parseCsvObjects(csvText);
  const headers = objects.length ? Object.keys(objects[0]) : parseCsvHeaders(csvText);
  const cols = detectColumns(headers);

  const detail = stripControl(
    `headers=[${headers.join(" | ")}] → ` +
      `mapeo: nombre=${cols.firstName ?? cols.fullName ?? "—"}, ` +
      `apellido=${cols.lastName ?? "—"}, email=${cols.email ?? "—"}, ` +
      `tel=${cols.phone ?? "—"}, fitune_id=${cols.fituneId ?? "—"}, ` +
      `creado=${cols.creationDate ?? "—"}`
  );

  if (!cols.email) {
    // Sin columna de email no podemos hacer matching seguro. Abortar con
    // diagnóstico para que Mel vea los headers reales y ajustemos detectColumns.
    throw new Error(
      `No se detectó columna de email en el CSV. ${detail}`
    );
  }

  // Normalizar + dedupe (último gana) por fitune_id/email.
  const byKey = new Map<string, NormalizedRow>();
  let seen = 0;
  for (const obj of objects) {
    const r = normalizeRow(obj, cols);
    seen++;
    if (!r) continue;
    const key = r.fituneId ? `f:${r.fituneId}` : `e:${r.email}`;
    byKey.set(key, r);
  }
  const rows = Array.from(byKey.values());

  // Cargar clientes existentes (id, fitune_id, email + campos para diff).
  const existing: ExistingClient[] = [];
  {
    const pageSize = 1000;
    let from = 0;
    for (;;) {
      const { data, error } = await supabase
        .from("clients")
        .select("id, nombre, apellido, email, telefono, fitune_id, created_at, origen")
        .range(from, from + pageSize - 1);
      if (error) throw new Error(`Error leyendo clients: ${error.message}`);
      if (!data || data.length === 0) break;
      existing.push(...(data as ExistingClient[]));
      if (data.length < pageSize) break;
      from += pageSize;
    }
  }

  const byFitune = new Map<string, ExistingClient>();
  const byEmail = new Map<string, ExistingClient>();
  for (const c of existing) {
    if (c.fitune_id) byFitune.set(c.fitune_id, c);
    byEmail.set(c.email.toLowerCase(), c);
  }

  const toInsert: Array<{
    nombre: string;
    apellido: string;
    email: string;
    telefono: string | null;
    fitune_id: string | null;
    created_at?: string;
    origen?: string | null;
  }> = [];
  const toUpdate: Array<{ id: string; patch: Record<string, unknown> }> = [];
  let skipped = 0;

  for (const r of rows) {
    const match =
      (r.fituneId && byFitune.get(r.fituneId)) || byEmail.get(r.email) || null;

    if (!match) {
      toInsert.push({
        nombre: r.nombre,
        apellido: r.apellido,
        email: r.email,
        telefono: r.telefono,
        fitune_id: r.fituneId,
        // Fecha REAL de alta en FitTune (del CSV). Si no viene, el default now()
        // del schema aplica. Evita el bug de "Cliente desde mañana" por UTC.
        ...(r.createdAt ? { created_at: r.createdAt } : {}),
        ...(r.origen ? { origen: r.origen } : {}),
      });
      continue;
    }

    // Diff: solo actualizar campos que realmente cambian.
    const patch: Record<string, unknown> = {};
    if (r.nombre && r.nombre !== match.nombre) patch.nombre = r.nombre;
    if (r.apellido !== match.apellido) patch.apellido = r.apellido;
    // No pisar fitune_id existente con null; solo setear si falta o cambió.
    if (r.fituneId && r.fituneId !== match.fitune_id)
      patch.fitune_id = r.fituneId;
    // Teléfono: setear si viene y es distinto (no borrar uno existente con null).
    if (r.telefono && r.telefono !== match.telefono)
      patch.telefono = r.telefono;
    // Email: solo si el match fue por fitune_id y el email cambió. Evitar
    // colisiones con el unique — si otro cliente ya tiene ese email, no tocar.
    if (
      r.email !== match.email.toLowerCase() &&
      r.fituneId &&
      match.fitune_id === r.fituneId
    ) {
      const collision = byEmail.get(r.email);
      if (!collision || collision.id === match.id) patch.email = r.email;
    }
    // created_at: alinear a la fecha REAL de alta en FitTune si difiere de lo
    // guardado. Auto-cura filas viejas con created_at = hora del sync (que por
    // UTC mostraba "Cliente desde mañana"). Solo toca clientes presentes en el
    // CSV (en sync "Hoy" = los recientes), no la tabla entera.
    if (r.createdAt && match.created_at?.slice(0, 10) !== r.createdAt) {
      patch.created_at = r.createdAt;
    }
    // Origen ("Fuente principal"): setear/actualizar si viene y cambió.
    if (r.origen && r.origen !== match.origen) {
      patch.origen = r.origen;
    }

    if (Object.keys(patch).length > 0) {
      toUpdate.push({ id: match.id, patch });
    } else {
      skipped++;
    }
  }

  // Ejecutar inserts en chunks. Recolectamos los nombres de los que entran
  // (para el resumen detallado en la UI).
  let inserted = 0;
  const newNames: string[] = [];
  const fullName = (r: { nombre: string; apellido: string }) =>
    `${r.nombre} ${r.apellido}`.trim();
  for (let i = 0; i < toInsert.length; i += CHUNK) {
    const chunk = toInsert.slice(i, i + CHUNK);
    const { error, count } = await supabase
      .from("clients")
      .insert(chunk, { count: "exact" });
    if (error) {
      // Un chunk puede fallar por un email duplicado raro; reintentar fila por
      // fila para no perder el resto.
      for (const row of chunk) {
        const { error: e1 } = await supabase.from("clients").insert(row);
        if (!e1) {
          inserted++;
          newNames.push(fullName(row));
        } else skipped++;
      }
    } else {
      inserted += count ?? chunk.length;
      for (const row of chunk) newNames.push(fullName(row));
    }
  }

  // Ejecutar updates (uno por uno; son pocos en estado estable).
  let updated = 0;
  for (const u of toUpdate) {
    const { error } = await supabase
      .from("clients")
      .update(u.patch)
      .eq("id", u.id);
    if (!error) updated++;
    else skipped++;
  }

  return { seen, inserted, updated, skipped, detail, newNames: newNames.slice(0, 30) };
}
