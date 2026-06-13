import { unstable_noStore as noStore } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { getMexicoToday } from "@/lib/dates";
import {
  inferClassByWeekday,
  getDaySchedule,
  getCapacity,
  weekdayLabel,
} from "@/lib/catalog";
import type { AgendaDay, AgendaPerson, AgendaSlot } from "@/lib/types";
import { AgendaClient } from "./agenda-client";

// Mismo combo que /clientes y /bandeja: data siempre fresca.
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";
// El botón de sync corre sobre esta ruta (Browserbase + Metabase, lento).
export const maxDuration = 60;

/** Cuántos días hacia adelante muestra la agenda (incluye hoy). */
const DAYS = 14;
/** Cuántos días hacia atrás traemos para "Reservas pasadas" (solo los que
 *  tengan reservas se muestran). El sync trae 14 días futuros, que al pasar el
 *  tiempo quedan como historial — por eso hay data pasada disponible. */
const PAST_DAYS = 14;

function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(
    dt.getDate()
  ).padStart(2, "0")}`;
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

interface ReservationRow {
  cliente_nombre: string;
  fecha: string;
  hora: string;
  clase: string | null;
  estado: string | null;
  asistencia: string | null;
  origen: string | null;
  espacios: number | null;
}

export default async function AgendaPage() {
  noStore();
  const supabase = createServiceClient();

  const today = getMexicoToday();
  const end = addDaysISO(today, DAYS - 1);
  const tomorrow = addDaysISO(today, 1);
  const yesterday = addDaysISO(today, -1);
  const pastStart = addDaysISO(today, -PAST_DAYS);

  const { data, error } = await supabase
    .from("reservations")
    .select("cliente_nombre, fecha, hora, clase, estado, asistencia, origen, espacios")
    .gte("fecha", pastStart)
    .lte("fecha", end)
    .order("fecha", { ascending: true })
    .order("hora", { ascending: true });

  if (error) {
    return (
      <main className="container mx-auto max-w-2xl px-6 py-12">
        <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg">
          <strong>Error cargando la agenda:</strong> {error.message}
        </div>
      </main>
    );
  }

  const rows = (data ?? []) as ReservationRow[];

  // fecha → hora → reservas
  const byDay = new Map<string, Map<string, ReservationRow[]>>();
  for (const r of rows) {
    if (!byDay.has(r.fecha)) byDay.set(r.fecha, new Map());
    const slots = byDay.get(r.fecha)!;
    if (!slots.has(r.hora)) slots.set(r.hora, []);
    slots.get(r.hora)!.push(r);
  }

  const isCancel = (s: string | null) => (s ?? "").toLowerCase().startsWith("cancel");
  const isAttended = (s: string | null) => (s ?? "").toLowerCase().startsWith("asist");

  function buildDay(fecha: string): AgendaDay {
    const clase = inferClassByWeekday(fecha);
    const schedule = getDaySchedule(fecha) ?? [];
    const dataSlots = byDay.get(fecha) ?? new Map<string, ReservationRow[]>();

    // Unión de los horarios fijos del día + cualquier hora presente en datos.
    const horasSet = new Set<string>(schedule);
    for (const h of Array.from(dataSlots.keys())) horasSet.add(h);
    const horas = Array.from(horasSet).sort();

    const slots: AgendaSlot[] = horas.map((hora) => {
      const reservas = dataSlots.get(hora) ?? [];
      const personas: AgendaPerson[] = reservas
        .map((r) => ({
          nombre: r.cliente_nombre,
          asistio: isAttended(r.asistencia),
          cancelada: isCancel(r.estado),
          origen: r.origen,
        }))
        .sort((a, b) => {
          // Canceladas al final; luego por nombre.
          if (a.cancelada !== b.cancelada) return a.cancelada ? 1 : -1;
          return a.nombre.localeCompare(b.nombre, "es");
        });
      const reservados = personas.filter((p) => !p.cancelada).length;
      return { hora, reservados, capacidad: getCapacity(fecha, hora), personas };
    });

    const totalReservados = slots.reduce((acc, s) => acc + s.reservados, 0);
    const wd = weekdayLabel(fecha) ?? "";
    const dayNum = Number(fecha.split("-")[2]);
    const diaLabel =
      fecha === today
        ? "Hoy"
        : fecha === tomorrow
          ? "Mañana"
          : fecha === yesterday
            ? "Ayer"
            : `${cap(wd)} ${dayNum}`;

    return {
      fecha,
      diaLabel,
      weekdayName: cap(wd),
      clase,
      cerrado: clase === null,
      slots,
      totalReservados,
    };
  }

  // Días futuros (incluye hoy).
  const days: AgendaDay[] = [];
  for (let i = 0; i < DAYS; i++) days.push(buildDay(addDaysISO(today, i)));

  // Reservas pasadas: solo los días que SÍ tuvieron reservas (evita días vacíos),
  // más reciente primero (ayer arriba).
  const pastDays: AgendaDay[] = [];
  for (let i = 1; i <= PAST_DAYS; i++) {
    const fecha = addDaysISO(today, -i);
    if (byDay.has(fecha)) pastDays.push(buildDay(fecha));
  }

  // Última corrida de sync de reservas (para "sincronizado hace X").
  const { data: lastRun } = await supabase
    .from("sync_runs")
    .select("status, finished_at, started_at")
    .eq("kind", "reservations")
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const lastSync = lastRun
    ? {
        status: lastRun.status as "running" | "success" | "error",
        finished_at: (lastRun.finished_at as string | null) ?? null,
        started_at: (lastRun.started_at as string | null) ?? null,
      }
    : null;

  return <AgendaClient days={days} pastDays={pastDays} lastSync={lastSync} />;
}
