/**
 * sync-reservations.ts
 * Toma el CSV del reporte "Reservas de clases" de FitTune y lo refleja en la
 * tabla `reservations` de Supabase. Alimenta /agenda.
 *
 * Diseño (decisiones con Mel, 2026-06-10):
 *  - Dirección: FitTune → app. NO toca FitTune.
 *  - Dedup/upsert por `fitune_booking_id` ("ID de reserva", ej "ICSAMJ").
 *  - Match de cliente por correo (case-insensitive) → fallback nombre completo
 *    normalizado. client_id nullable (la reserva existe igual).
 *  - Clase canónica derivada del día de la semana (WEEKLY_SCHEDULE), NO del
 *    nombre de FitTune (que viene decorado: "Fire 🆙🔥", "✨NEW IN ✨ Mat Pilates").
 *  - NO destructivo: upsert; nunca borra. Las cancelaciones llegan como
 *    estado='Cancelado' (la fila sigue en el reporte), así que se actualizan.
 *  - Tolerante a headers (FitTune puede renombrar columnas).
 */

import { createServiceClient } from "@/lib/supabase/server";
import { parseCsvObjects, parseCsvHeaders } from "@/lib/csv";
import { inferClassByWeekday } from "@/lib/catalog";

export interface ReservationsSyncResult {
  seen: number; // filas de datos en el CSV
  inserted: number;
  updated: number;
  skipped: number; // sin ID de reserva / sin fecha / sin hora
  active: number; // cuántas quedaron en estado "Reservado" (info)
  detail: string; // diagnóstico (headers detectados) — se guarda en sync_runs
  newNames: string[]; // "Cliente — Clase · fecha hora" de las reservas nuevas (UI)
}

// ─── Normalización (helpers locales; duplicados a propósito para no acoplar) ──

function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function stripControl(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]/g, "");
}
function normHeader(h: string): string {
  return stripAccents(h).toLowerCase().replace(/[^a-z0-9]/g, "");
}
function cleanName(raw: string): string {
  return raw
    .replace(/\bwellhub\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function normName(s: string): string {
  return stripAccents(cleanName(s)).toLowerCase();
}

const SPANISH_MONTHS: Record<string, number> = {
  enero: 1, ene: 1, febrero: 2, feb: 2, marzo: 3, mar: 3, abril: 4, abr: 4,
  mayo: 5, may: 5, junio: 6, jun: 6, julio: 7, jul: 7, agosto: 8, ago: 8,
  septiembre: 9, setiembre: 9, sep: 9, sept: 9, octubre: 10, oct: 10,
  noviembre: 11, nov: 11, diciembre: 12, dic: 12,
};

/** "Junio 10, 2026" / "10 de junio de 2026" / ISO → "YYYY-MM-DD". null si no. */
function parseSpanishDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const m1 = s.match(/^([A-Za-zÁÉÍÓÚáéíóúñ]+)\s+(\d{1,2}),?\s+(\d{4})$/);
  const m2 = s.match(/^(\d{1,2})\s+de\s+([A-Za-zÁÉÍÓÚáéíóúñ]+)\s+de\s+(\d{4})$/i);
  let monthName: string, day: string, year: string;
  if (m1) [, monthName, day, year] = m1;
  else if (m2) [, day, monthName, year] = m2;
  else return null;
  const mon = SPANISH_MONTHS[stripAccents(monthName).toLowerCase()];
  if (!mon) return null;
  return `${year}-${String(mon).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/** "9:15" → "09:15"; "7:5" → "07:05". Deja "HH:mm" intactos. null si no parsea. */
function normalizeHora(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(\d{1,2}):(\d{1,2})/);
  if (!m) return null;
  return `${m[1].padStart(2, "0")}:${m[2].padStart(2, "0")}`;
}

// ─── Detección de columnas ──────────────────────────────────────────────────

interface ColumnMap {
  fechaClase?: string;
  horaClase?: string;
  clase?: string;
  contacto?: string;
  correo?: string;
  bookingId?: string;
  estado?: string;
  asistencia?: string;
  origen?: string;
  espacios?: string;
}

/**
 * Mapea headers reales → roles. OJO con las columnas "hermanas":
 *  - "Fecha de la clase" vs "Fecha de reserva"/"Fecha de cancelación" → exijo "clase".
 *  - "Hora de clase" vs "Hora de reserva"/"Hora de cancelación" → exijo "clase".
 *  - "Origen de reserva" vs "Origen de cancelación"/"Origen de check-in".
 *  - "Clase" (nombre) vs "Día de clase"/"Hora de clase" → exijo igualdad exacta.
 */
function detectColumns(headers: string[]): ColumnMap {
  const map: ColumnMap = {};
  for (const h of headers) {
    const n = normHeader(h);
    if (!n) continue;

    if (!map.fechaClase && n.includes("fecha") && n.includes("clase")) {
      map.fechaClase = h;
      continue;
    }
    if (!map.horaClase && n.includes("hora") && n.includes("clase")) {
      map.horaClase = h;
      continue;
    }
    if (!map.clase && n === "clase") {
      map.clase = h;
      continue;
    }
    if (!map.bookingId && (n === "idreserva" || (n.includes("id") && n.includes("reserva")))) {
      map.bookingId = h;
      continue;
    }
    if (!map.origen && n.includes("origen") && n.includes("reserva")) {
      map.origen = h;
      continue;
    }
    if (!map.contacto && n === "contacto") {
      map.contacto = h;
      continue;
    }
    if (!map.correo && (n.includes("correo") || n.includes("email") || n.includes("mail"))) {
      map.correo = h;
      continue;
    }
    if (!map.estado && n === "estado") {
      map.estado = h;
      continue;
    }
    if (!map.asistencia && n.includes("asistencia")) {
      map.asistencia = h;
      continue;
    }
    if (!map.espacios && (n === "espacios" || n.includes("espacio"))) {
      map.espacios = h;
      continue;
    }
  }
  return map;
}

interface NormalizedRow {
  bookingId: string;
  clienteNombre: string;
  correo: string | null;
  fecha: string; // YYYY-MM-DD
  hora: string; // HH:mm
  claseRaw: string | null;
  estado: string | null;
  asistencia: string | null;
  origen: string | null;
  espacios: number;
}

function normalizeRow(
  obj: Record<string, string>,
  cols: ColumnMap
): NormalizedRow | null {
  const bookingId = (cols.bookingId ? obj[cols.bookingId] : "").trim();
  if (!bookingId) return null; // sin ID no podemos dedupear con seguridad

  const fecha = parseSpanishDate(cols.fechaClase ? obj[cols.fechaClase] : undefined);
  const hora = normalizeHora(cols.horaClase ? obj[cols.horaClase] : undefined);
  if (!fecha || !hora) return null; // sin fecha/hora la reserva no ubica un slot

  const correo = (cols.correo ? obj[cols.correo] : "").trim().toLowerCase();
  let nombre = cleanName(cols.contacto ? (obj[cols.contacto] ?? "") : "");
  if (!nombre) nombre = correo ? correo.split("@")[0] : "—";

  const espaciosRaw = cols.espacios ? (obj[cols.espacios] ?? "").trim() : "";
  const espacios = Number.parseInt(espaciosRaw, 10);

  return {
    bookingId: stripControl(bookingId),
    clienteNombre: stripControl(nombre),
    correo: correo ? stripControl(correo) : null,
    fecha,
    hora,
    claseRaw: cols.clase ? stripControl((obj[cols.clase] ?? "").trim()) || null : null,
    estado: cols.estado ? stripControl((obj[cols.estado] ?? "").trim()) || null : null,
    asistencia: cols.asistencia
      ? stripControl((obj[cols.asistencia] ?? "").trim()) || null
      : null,
    origen: cols.origen ? stripControl((obj[cols.origen] ?? "").trim()) || null : null,
    espacios: Number.isFinite(espacios) && espacios > 0 ? espacios : 1,
  };
}

// ─── Upsert ─────────────────────────────────────────────────────────────────

interface ExistingClient {
  id: string;
  nombre: string;
  apellido: string;
  email: string;
}

const CHUNK = 200;

export async function syncReservationsFromCsv(
  csvText: string
): Promise<ReservationsSyncResult> {
  const supabase = createServiceClient();

  const objects = parseCsvObjects(csvText);
  const headers = objects.length ? Object.keys(objects[0]) : parseCsvHeaders(csvText);
  const cols = detectColumns(headers);

  const detail = stripControl(
    `headers=[${headers.join(" | ")}] → mapeo: fecha=${cols.fechaClase ?? "—"}, ` +
      `hora=${cols.horaClase ?? "—"}, clase=${cols.clase ?? "—"}, ` +
      `contacto=${cols.contacto ?? "—"}, correo=${cols.correo ?? "—"}, ` +
      `id=${cols.bookingId ?? "—"}, estado=${cols.estado ?? "—"}, ` +
      `asistencia=${cols.asistencia ?? "—"}, origen=${cols.origen ?? "—"}`
  );

  if (!cols.bookingId || !cols.fechaClase || !cols.horaClase) {
    throw new Error(
      `Faltan columnas clave en el CSV de reservas (id/fecha/hora). ${detail}`
    );
  }

  // Normalizar + dedupe (último gana) por booking id.
  const byId = new Map<string, NormalizedRow>();
  let seen = 0;
  let skipped = 0;
  for (const obj of objects) {
    seen++;
    const r = normalizeRow(obj, cols);
    if (!r) {
      skipped++;
      continue;
    }
    byId.set(r.bookingId, r);
  }
  const rows = Array.from(byId.values());

  // Cargar clientes para el match (correo → nombre completo).
  const clients: ExistingClient[] = [];
  {
    const pageSize = 1000;
    let from = 0;
    for (;;) {
      const { data, error } = await supabase
        .from("clients")
        .select("id, nombre, apellido, email")
        .range(from, from + pageSize - 1);
      if (error) throw new Error(`Error leyendo clients: ${error.message}`);
      if (!data || data.length === 0) break;
      clients.push(...(data as ExistingClient[]));
      if (data.length < pageSize) break;
      from += pageSize;
    }
  }
  const byEmail = new Map<string, string>(); // email → client_id
  const byName = new Map<string, string | null>(); // fullname → client_id | null(ambiguo)
  for (const c of clients) {
    if (c.email) byEmail.set(c.email.toLowerCase(), c.id);
    const fn = normName(`${c.nombre} ${c.apellido}`);
    byName.set(fn, byName.has(fn) ? null : c.id); // null marca nombre ambiguo
  }

  function matchClient(r: NormalizedRow): string | null {
    if (r.correo && byEmail.has(r.correo)) return byEmail.get(r.correo)!;
    const fn = normName(r.clienteNombre);
    const byN = byName.get(fn);
    return byN ?? null; // null si no existe o es ambiguo
  }

  // Traemos las reservas existentes CON sus campos comparables, para distinguir
  // "actualizada de verdad" (cambió algún campo) de "ya estaba igual" (re-upsert
  // sin cambios reales). Sin esto, cada corrida marcaba TODAS las existentes como
  // "actualizadas" solo porque se re-escriben (y se pisa synced_at) — puro ruido.
  const COMPARE_KEYS = [
    "client_id", "cliente_nombre", "correo", "fecha", "hora",
    "clase", "clase_raw", "estado", "asistencia", "origen", "espacios",
  ] as const;
  type CompareRec = Record<(typeof COMPARE_KEYS)[number], unknown>;

  const existingById = new Map<string, CompareRec>();
  {
    const ids = rows.map((r) => r.bookingId);
    const selectCols = ["fitune_booking_id", ...COMPARE_KEYS].join(", ");
    for (let i = 0; i < ids.length; i += 1000) {
      const chunk = ids.slice(i, i + 1000);
      const { data } = await supabase
        .from("reservations")
        .select(selectCols)
        .in("fitune_booking_id", chunk);
      for (const row of (data ?? []) as unknown as Record<string, unknown>[])
        existingById.set(String(row.fitune_booking_id), row as CompareRec);
    }
  }
  const existingIds = new Set(existingById.keys());

  const nowIso = new Date().toISOString();
  const records = rows.map((r) => ({
    fitune_booking_id: r.bookingId,
    client_id: matchClient(r),
    cliente_nombre: r.clienteNombre,
    correo: r.correo,
    fecha: r.fecha,
    hora: r.hora,
    clase: inferClassByWeekday(r.fecha) ?? null, // canónica por día de la semana
    clase_raw: r.claseRaw,
    estado: r.estado,
    asistencia: r.asistencia,
    origen: r.origen,
    espacios: r.espacios,
    synced_at: nowIso,
  }));

  let upsertOk = 0;
  for (let i = 0; i < records.length; i += CHUNK) {
    const chunk = records.slice(i, i + CHUNK);
    const { error } = await supabase
      .from("reservations")
      .upsert(chunk, { onConflict: "fitune_booking_id" });
    if (error) {
      // Reintento fila por fila para no perder el resto del chunk.
      for (const rec of chunk) {
        const { error: e1 } = await supabase
          .from("reservations")
          .upsert(rec, { onConflict: "fitune_booking_id" });
        if (!e1) upsertOk++;
        else skipped++;
      }
    } else {
      upsertOk += chunk.length;
    }
  }

  const nuevas = rows.filter((r) => !existingIds.has(r.bookingId));
  const inserted = nuevas.length;

  // "Actualizada de verdad" = ya existía y al menos un campo comparable cambió.
  // Las que ya estaban idénticas NO cuentan (caen en "sin cambios") — esto quita
  // el ruido de ver "N actualizadas" en cada sync aunque nada haya cambiado.
  const norm = (v: unknown) => (v == null ? "" : String(v));
  let updated = 0;
  for (const rec of records) {
    const prev = existingById.get(rec.fitune_booking_id);
    if (!prev) continue; // es nueva → ya contada en inserted
    const recAny = rec as Record<string, unknown>;
    const changed = COMPARE_KEYS.some((k) => norm(recAny[k]) !== norm(prev[k]));
    if (changed) updated++;
  }
  const active = rows.filter(
    (r) => (r.estado ?? "").toLowerCase().startsWith("reserv")
  ).length;

  // Nombres de las reservas nuevas para el resumen en la UI: "Cliente — Clase · D mmm HH:mm".
  const SHORT_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const fechaCorta = (iso: string) => {
    const [, m, d] = iso.split("-").map(Number);
    return `${d} ${SHORT_MONTHS[m - 1] ?? ""}`;
  };
  const newNames = nuevas.slice(0, 30).map((r) => {
    const clase = inferClassByWeekday(r.fecha);
    return `${r.clienteNombre} — ${clase ? clase + " · " : ""}${fechaCorta(r.fecha)} ${r.hora}`;
  });

  return { seen, inserted, updated, skipped, active, detail, newNames };
}
