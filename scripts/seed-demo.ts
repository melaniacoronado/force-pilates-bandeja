/**
 * scripts/seed-demo.ts
 *
 * Llena la base con datos INVENTADOS para enseñar la app: clientas, membresías,
 * reservas, coaches y cuatro tarjetas pendientes en la bandeja.
 *
 * Las fechas se calculan desde hoy, así que conviene correrlo antes de cada
 * demo para que la agenda no se vea vieja. REEMPLAZA los datos existentes.
 *
 *     npm run seed:demo              # reemplaza y carga
 *     npm run seed:demo -- --check   # solo revisa; no escribe nada
 *
 * Seguros, los dos antes de tocar la base:
 *   1. Exige NEXT_PUBLIC_DEMO_MODE=true.
 *   2. Se niega a correr si encuentra un correo que no sea @example.com, en
 *      clientas, reservas o mensajes. Ese dominio está reservado para ejemplos
 *      (RFC 2606): un correo ahí no puede ser de una persona real.
 */

import dotenv from "dotenv";
import path from "path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  PACKAGE_PRICES,
  PACKAGE_VALIDITY_DAYS,
  getCapacity,
  getDaySchedule,
  inferClassByWeekday,
  weekdayLabel,
  type Package,
} from "../src/lib/catalog";
import { getMexicoToday } from "../src/lib/dates";
import { sesionesFromPaquete } from "../src/lib/sesiones";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

const DEMO_DOMAIN = "@example.com";
const PAST_DAYS = 14;
const FUTURE_DAYS = 13;

// ─── Datos ──────────────────────────────────────────────────────────────────

interface Persona {
  nombre: string;
  apellido: string;
  origen: "FitTune" | "Wellhub" | "TotalPass";
  /** Sin paquete: entra por Wellhub/TotalPass, que no usan membresía. */
  paquete?: Package;
  /** Días desde hoy en que empezó el paquete (negativo = pasado). */
  inicio?: number;
  /** Sesiones que le quedan libres. */
  libres?: number;
}

const PERSONAS: Persona[] = [
  { nombre: "Abril", apellido: "Quintanar", origen: "FitTune", paquete: "8 Sesiones", inicio: -15, libres: 3 },
  { nombre: "Bárbara", apellido: "Olvera", origen: "FitTune", paquete: "12 Sesiones", inicio: -18, libres: 4 },
  { nombre: "Carolina", apellido: "Montaño", origen: "FitTune", paquete: "Ilimitado", inicio: -16 },
  { nombre: "Danna", apellido: "Escobedo", origen: "FitTune", paquete: "8 Sesiones", inicio: -26, libres: 2 },
  { nombre: "Elisa", apellido: "Barragán", origen: "FitTune", paquete: "4 Sesiones", inicio: -14, libres: 1 },
  { nombre: "Frida", apellido: "Zepeda", origen: "FitTune", paquete: "16 Sesiones", inicio: -17, libres: 6 },
  { nombre: "Greta", apellido: "Lozada", origen: "FitTune", paquete: "8 Sesiones", inicio: -10, libres: 4 },
  { nombre: "Helena", apellido: "Bustos", origen: "FitTune", paquete: "12 Sesiones", inicio: -27, libres: 2 },
  { nombre: "Inés", apellido: "Carranza", origen: "FitTune", paquete: "Ilimitado", inicio: -8 },
  { nombre: "Jimena", apellido: "Pacheco", origen: "FitTune", paquete: "4 Sesiones", inicio: -5, libres: 2 },
  { nombre: "Karla", apellido: "Verdugo", origen: "FitTune", paquete: "8 Sesiones", inicio: -20, libres: 0 },
  { nombre: "Lorena", apellido: "Ibáñez", origen: "FitTune", paquete: "16 Sesiones", inicio: -12, libres: 8 },
  { nombre: "Miranda", apellido: "Solís", origen: "FitTune", paquete: "Sesión Prueba", inicio: -2, libres: 0 },
  { nombre: "Noemí", apellido: "Arriaga", origen: "FitTune", paquete: "12 Sesiones", inicio: -6, libres: 7 },
  // Paquete ya vencido: aparecen como "sin paquete".
  { nombre: "Olivia", apellido: "Tejeda", origen: "FitTune", paquete: "8 Sesiones", inicio: -41, libres: 4 },
  { nombre: "Paulina", apellido: "Rangel", origen: "FitTune", paquete: "4 Sesiones", inicio: -38, libres: 2 },
  { nombre: "Regina", apellido: "Cordero", origen: "FitTune", paquete: "12 Sesiones", inicio: -45, libres: 9 },
  { nombre: "Samantha", apellido: "Villegas", origen: "Wellhub" },
  { nombre: "Tamara", apellido: "Luján", origen: "Wellhub" },
  { nombre: "Úrsula", apellido: "Peralta", origen: "Wellhub" },
  { nombre: "Vanessa", apellido: "Macías", origen: "Wellhub" },
  { nombre: "Ximena", apellido: "Duarte", origen: "Wellhub" },
  { nombre: "Yolanda", apellido: "Nájera", origen: "TotalPass" },
  { nombre: "Zoé", apellido: "Gallardo", origen: "TotalPass" },
  { nombre: "Aitana", apellido: "Robledo", origen: "TotalPass" },
];

const COACHES = ["Valeria", "Daniela", "Sofía"];

// ─── Helpers ────────────────────────────────────────────────────────────────

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function emailOf(nombre: string, apellido: string): string {
  const slug = `${nombre}.${apellido}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return `${slug}${DEMO_DOMAIN}`;
}

/** Azar con semilla fija: el mismo día siempre produce los mismos datos. */
function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─── Generación (sin tocar la base) ─────────────────────────────────────────

export function buildDemoData(today: string) {
  const random = seededRandom(Number(today.replace(/-/g, "")));

  const clients = PERSONAS.map((p, i) => ({
    id: crypto.randomUUID(),
    nombre: p.nombre,
    apellido: p.apellido,
    email: emailOf(p.nombre, p.apellido),
    origen: p.origen,
    created_at: `${addDays(today, p.inicio ?? -(20 + i * 3))}T16:00:00Z`,
  }));

  // Ventana y cupo de cada una, para que las reservas cuadren con su paquete.
  const booking = PERSONAS.map((p, i) => {
    const total = p.paquete ? sesionesFromPaquete(p.paquete) : null;
    const from = addDays(today, p.inicio ?? -PAST_DAYS);
    return {
      i,
      from,
      to: p.paquete ? addDays(from, PACKAGE_VALIDITY_DAYS) : addDays(today, FUTURE_DAYS),
      left: total === null ? 12 : total - (p.libres ?? 0),
      booked: 0,
    };
  });

  const reservations: Record<string, unknown>[] = [];
  const slots: { fecha: string; hora: string }[] = [];

  for (let d = -PAST_DAYS; d <= FUTURE_DAYS; d++) {
    const fecha = addDays(today, d);
    const bookedToday = new Set<number>(); // una clase por persona al día
    for (const hora of getDaySchedule(fecha) ?? []) {
      slots.push({ fecha, hora });
      // Los días lejanos se ven más vacíos, como en una agenda real.
      const demand = d > 7 ? 1.6 : d > 2 ? 2.4 : 3.2;
      const wanted = Math.min(getCapacity(fecha, hora), Math.floor(random() * demand + 0.5));
      const candidates = booking
        .filter((b) => b.left > 0 && fecha >= b.from && fecha <= b.to && !bookedToday.has(b.i))
        .map((b) => ({ b, rank: random() / b.left }))
        .sort((x, y) => x.rank - y.rank)
        .slice(0, wanted);

      for (const { b } of candidates) {
        const persona = PERSONAS[b.i];
        const cancelada = random() < 0.06;
        bookedToday.add(b.i);
        if (!cancelada) {
          b.left--;
          b.booked++;
        }
        reservations.push({
          fitune_booking_id: `DEMO-${String(reservations.length + 1).padStart(4, "0")}`,
          client_id: clients[b.i].id,
          cliente_nombre: `${persona.nombre} ${persona.apellido}`,
          correo: clients[b.i].email,
          fecha,
          hora,
          clase: inferClassByWeekday(fecha),
          estado: cancelada ? "Cancelado" : "Reservado",
          asistencia: cancelada ? "Cancelado" : d < 0 ? "Asistió" : "Pendiente",
          origen: persona.origen === "FitTune" ? "Webapp/app" : persona.origen,
          espacios: 1,
        });
      }
    }
  }

  const memberships = PERSONAS.flatMap((p, i) => {
    if (!p.paquete) return [];
    const total = sesionesFromPaquete(p.paquete);
    const inicio = addDays(today, p.inicio ?? 0);
    const fin = addDays(inicio, PACKAGE_VALIDITY_DAYS);
    return [
      {
        client_id: clients[i].id,
        paquete: p.paquete,
        precio: PACKAGE_PRICES[p.paquete],
        metodo_pago: i % 3 === 0 ? "Efectivo" : "Transferencia",
        sesiones_totales: total,
        // Vencidos: parte de lo usado quedó antes de la agenda que generamos.
        sesiones_usadas:
          total === null ? 0 : fin < today ? total - (p.libres ?? 0) : booking[i].booked,
        fecha_inicio: inicio,
        fecha_fin: fin,
        created_at: `${inicio}T16:00:00Z`,
      },
    ];
  });

  const coaches = COACHES.map((nombre) => ({ id: crypto.randomUUID(), nombre }));
  // Los últimos días van sin coach, para poder enseñar la asignación.
  const slotCoaches = slots
    .filter((s) => s.fecha <= addDays(today, 6))
    .map((s, i) => ({ ...s, coach_id: coaches[(i + Math.floor(i / 4)) % coaches.length].id }));

  return { clients, memberships, reservations, coaches, slotCoaches, actions: buildActions(today) };
}

/** Una tarjeta de cada tipo, completas: se pueden confirmar sin editar nada. */
function buildActions(today: string) {
  // Primer día abierto a partir de pasado mañana.
  let fecha = addDays(today, 2);
  while (!getDaySchedule(fecha)) fecha = addDays(fecha, 1);
  const hora = getDaySchedule(fecha)![0];
  const clase = inferClassByWeekday(fecha);
  const cuando = `el ${weekdayLabel(fecha)} a las ${hora}`;
  const reserva = { clase, clase_raw: null, fecha, hora };

  const base = { channel: "whatsapp", status: "pending", warnings: [] as string[] };
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

  return [
    {
      ...base,
      type: "cliente",
      is_voice_note: false,
      raw_message: `Agrega a Fernanda Colín, correo ${emailOf("Fernanda", "Colín")}`,
      parsed_data: {
        nombre: "Fernanda",
        apellido: "Colín",
        email: emailOf("Fernanda", "Colín"),
      },
      created_at: minutesAgo(3),
    },
    {
      ...base,
      type: "membresia",
      is_voice_note: false,
      raw_message: "Te agrego paquete de 8 clases a Olivia Tejeda, pagó con transferencia",
      parsed_data: {
        cliente_nombre: "Olivia Tejeda",
        paquete: "8 Sesiones",
        paquete_raw: "paquete de 8 clases",
        precio: PACKAGE_PRICES["8 Sesiones"],
        metodo_pago: "Transferencia",
      },
      warnings: [`Precio default aplicado ($${PACKAGE_PRICES["8 Sesiones"]})`],
      created_at: minutesAgo(12),
    },
    {
      ...base,
      type: "reserva",
      is_voice_note: true,
      raw_message: `Agenda a Noemí Arriaga ${cuando}`,
      parsed_data: { cliente_nombre: "Noemí Arriaga", ...reserva },
      created_at: minutesAgo(25),
    },
    {
      ...base,
      type: "combo",
      is_voice_note: false,
      raw_message: `Crea cuenta a Julieta Marín, ${emailOf("Julieta", "Marín")}, 4 sesiones en efectivo y agéndala ${cuando}`,
      parsed_data: {
        kind: "cliente+membresia+reserva",
        cliente: {
          nombre: "Julieta",
          apellido: "Marín",
          email: emailOf("Julieta", "Marín"),
        },
        membresia: {
          paquete: "4 Sesiones",
          paquete_raw: "4 sesiones",
          precio: PACKAGE_PRICES["4 Sesiones"],
          metodo_pago: "Efectivo",
        },
        reserva,
      },
      warnings: [`Precio default aplicado ($${PACKAGE_PRICES["4 Sesiones"]})`],
      created_at: minutesAgo(41),
    },
  ];
}

// ─── Base de datos ──────────────────────────────────────────────────────────

async function readAll(db: SupabaseClient, table: string, columns: string) {
  const rows: Record<string, unknown>[] = [];
  for (;;) {
    const { data, error } = await db
      .from(table)
      .select(columns)
      .order("id")
      .range(rows.length, rows.length + 999);
    if (error) throw new Error(`leyendo ${table}: ${error.message}`);
    rows.push(...((data ?? []) as unknown as Record<string, unknown>[]));
    if (!data || data.length < 1000) return rows;
  }
}

/** Cuenta filas con algún correo fuera de @example.com. No imprime cuáles. */
async function findRealData(db: SupabaseClient): Promise<string[]> {
  const isReal = (email: unknown) =>
    !String(email ?? "").trim().toLowerCase().endsWith(DEMO_DOMAIN);
  const mentionsReal = (row: unknown) =>
    (JSON.stringify(row).match(/[^\s"'<>,;:()]+@[^\s"'<>,;:()]+/g) ?? []).some((e) =>
      isReal(e.replace(/[.\\]+$/, ""))
    );

  const [clients, reservations, actions] = await Promise.all([
    readAll(db, "clients", "id, email"),
    readAll(db, "reservations", "id, correo"),
    readAll(db, "pending_actions", "id, raw_message, parsed_data, confirm_payload"),
  ]);
  const found: [string, number][] = [
    ["clientas", clients.filter((c) => isReal(c.email)).length],
    ["reservas", reservations.filter((r) => isReal(r.correo)).length],
    ["mensajes", actions.filter(mentionsReal).length],
  ];
  return found.filter(([, n]) => n > 0).map(([label, n]) => `${n} ${label}`);
}

async function replaceData(db: SupabaseClient, data: ReturnType<typeof buildDemoData>) {
  // Hijos antes que padres al borrar; al revés al insertar.
  const tables: [string, object[]][] = [
    ["coaches", data.coaches],
    ["slot_coaches", data.slotCoaches],
    ["clients", data.clients],
    ["memberships", data.memberships],
    ["reservations", data.reservations],
    ["pending_actions", data.actions],
  ];
  for (const [table] of [...tables].reverse()) {
    const { error } = await db.from(table).delete().not("id", "is", null);
    if (error) throw new Error(`borrando ${table}: ${error.message}`);
  }
  for (const [table, rows] of tables) {
    const { error } = await db.from(table).insert(rows);
    if (error) throw new Error(`insertando ${table}: ${error.message}`);
    console.log(`  ✓ ${table}: ${rows.length}`);
  }
}

async function main() {
  if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true") {
    throw new Error("NEXT_PUBLIC_DEMO_MODE no es true en .env.local. No se tocó nada.");
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Faltan las variables de Supabase en .env.local. No se tocó nada.");
  }

  const db = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const real = await findRealData(db);
  if (real.length > 0) {
    throw new Error(
      `Hay datos que no son de demo (${real.join(", ")} con correo fuera de ${DEMO_DOMAIN}). No se tocó nada.`
    );
  }
  console.log("✓ No hay correos reales en la base.");
  if (process.argv.includes("--check")) return;

  const today = getMexicoToday();
  console.log(`Cargando datos ficticios con fecha base ${today}…`);
  await replaceData(db, buildDemoData(today));
  console.log("✓ Listo.");
}

if (process.argv[1] && /seed-demo\.(ts|cjs)$/.test(process.argv[1])) {
  main().catch((err: Error) => {
    console.error(`✗ ${err.message}`);
    process.exit(1);
  });
}
