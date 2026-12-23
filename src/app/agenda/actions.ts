"use server";

/**
 * Server Actions de /agenda — gestión de coaches y su asignación por slot.
 *
 * El dato de "quién da cada clase" NO viene de FitTune; vive solo en la app
 * (tablas `coaches` y `slot_coaches`, ver 20260613_class_coaches.sql) y se
 * edita desde la agenda.
 *
 * Decisiones de Mel (2026-06-13):
 *   • Coach por HORARIO (slot), no por día completo.
 *   • Asignación por FECHA concreta (clave fecha+hora) — cada día se asigna
 *     por separado, no hay plantilla semanal.
 *   • Roster de coaches (dropdown), no texto libre.
 *
 * Todas las escrituras usan el service client (bypass RLS) y revalidan /agenda.
 */

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import type { Coach } from "@/lib/types";
import { requireUserInAction } from "@/lib/auth/session";

export interface ActionResult {
  ok: boolean;
  error?: string;
}

/** Lista las coaches activas (orden alfabético). */
export async function listCoaches(): Promise<Coach[]> {
  await requireUserInAction();
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("coaches")
    .select("id, nombre, activo")
    .eq("activo", true)
    .order("nombre", { ascending: true });
  if (error) {
    console.error("[agenda] listCoaches error:", error.message);
    return [];
  }
  return (data ?? []) as Coach[];
}

/** Agrega una coach al roster. Idempotente por nombre (case-insensitive). */
export async function createCoach(
  nombre: string
): Promise<ActionResult & { coach?: Coach }> {
  await requireUserInAction();
  const limpio = nombre.trim().replace(/\s+/g, " ");
  if (!limpio) return { ok: false, error: "El nombre no puede estar vacío." };
  if (limpio.length > 60) return { ok: false, error: "Nombre demasiado largo." };

  const supabase = createServiceClient();

  // Si ya existe (activa) con ese nombre, no duplicar.
  const { data: existing } = await supabase
    .from("coaches")
    .select("id, nombre, activo")
    .eq("activo", true)
    .ilike("nombre", limpio)
    .maybeSingle();
  if (existing) {
    return { ok: true, coach: existing as Coach };
  }

  const { data, error } = await supabase
    .from("coaches")
    .insert({ nombre: limpio })
    .select("id, nombre, activo")
    .single();

  if (error) {
    // 23505 = unique violation (carrera contra el índice parcial).
    if (error.code === "23505") {
      return { ok: false, error: "Ya existe una coach con ese nombre." };
    }
    console.error("[agenda] createCoach error:", error.message);
    return { ok: false, error: "No se pudo agregar la coach." };
  }

  revalidatePath("/agenda");
  return { ok: true, coach: data as Coach };
}

/** Renombra una coach. */
export async function renameCoach(
  id: string,
  nombre: string
): Promise<ActionResult> {
  await requireUserInAction();
  const limpio = nombre.trim().replace(/\s+/g, " ");
  if (!limpio) return { ok: false, error: "El nombre no puede estar vacío." };
  if (limpio.length > 60) return { ok: false, error: "Nombre demasiado largo." };

  const supabase = createServiceClient();
  const { error } = await supabase
    .from("coaches")
    .update({ nombre: limpio })
    .eq("id", id);

  if (error) {
    if (error.code === "23505") {
      return { ok: false, error: "Ya existe una coach con ese nombre." };
    }
    console.error("[agenda] renameCoach error:", error.message);
    return { ok: false, error: "No se pudo renombrar." };
  }

  revalidatePath("/agenda");
  return { ok: true };
}

/**
 * Archiva una coach (activo=false). No se borra para preservar el histórico de
 * slots ya asignados (ON DELETE SET NULL solo aplica a borrado físico; al
 * archivar, las asignaciones conservan el coach_id y se siguen mostrando).
 */
export async function archiveCoach(id: string): Promise<ActionResult> {
  await requireUserInAction();
  const supabase = createServiceClient();
  const { error } = await supabase
    .from("coaches")
    .update({ activo: false })
    .eq("id", id);

  if (error) {
    console.error("[agenda] archiveCoach error:", error.message);
    return { ok: false, error: "No se pudo archivar." };
  }

  revalidatePath("/agenda");
  return { ok: true };
}

/**
 * Asigna (o quita) la coach de un slot concreto.
 *   coachId = uuid  → upsert por (fecha, hora).
 *   coachId = null  → borra la fila (= "sin coach").
 */
export async function setSlotCoach(
  fecha: string,
  hora: string,
  coachId: string | null
): Promise<ActionResult> {
  await requireUserInAction();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return { ok: false, error: "Fecha inválida." };
  }
  if (!/^\d{1,2}:\d{2}$/.test(hora)) {
    return { ok: false, error: "Hora inválida." };
  }

  const supabase = createServiceClient();

  if (coachId === null) {
    const { error } = await supabase
      .from("slot_coaches")
      .delete()
      .eq("fecha", fecha)
      .eq("hora", hora);
    if (error) {
      console.error("[agenda] setSlotCoach(delete) error:", error.message);
      return { ok: false, error: "No se pudo quitar la coach." };
    }
    revalidatePath("/agenda");
    return { ok: true };
  }

  const { error } = await supabase
    .from("slot_coaches")
    .upsert(
      { fecha, hora, coach_id: coachId, updated_at: new Date().toISOString() },
      { onConflict: "fecha,hora" }
    );

  if (error) {
    console.error("[agenda] setSlotCoach(upsert) error:", error.message);
    return { ok: false, error: "No se pudo asignar la coach." };
  }

  revalidatePath("/agenda");
  return { ok: true };
}

/** Una clase que dio una coach (slot asignado), con asistencia real. */
export interface CoachClassRow {
  fecha: string; // YYYY-MM-DD
  hora: string; // "HH:mm"
  asistieron: number; // personas que SÍ asistieron (no canceladas, no faltantes)
}

/**
 * Clases (slots) que tiene asignada una coach en un mes concreto.
 * `month` es 1–12. Devuelve ordenado por fecha y hora ascendente.
 * La clase de cada slot se infiere del día de la semana en el cliente
 * (WEEKLY_SCHEDULE), así que aquí solo devolvemos fecha+hora.
 *
 * `asistieron` = reservas del slot con asistencia confirmada ("Asistió"),
 * excluyendo canceladas y faltantes (las que no se marcaron como asistió).
 */
export async function getCoachClasses(
  coachId: string,
  year: number,
  month: number
): Promise<CoachClassRow[]> {
  await requireUserInAction();
  if (!coachId || month < 1 || month > 12) return [];

  const mm = String(month).padStart(2, "0");
  const start = `${year}-${mm}-01`;
  const lastDay = new Date(year, month, 0).getDate(); // día 0 del mes siguiente = último del actual
  const end = `${year}-${mm}-${String(lastDay).padStart(2, "0")}`;

  const supabase = createServiceClient();

  // Slots asignados a la coach + reservas del mes (en paralelo).
  const [slotsRes, resvRes] = await Promise.all([
    supabase
      .from("slot_coaches")
      .select("fecha, hora")
      .eq("coach_id", coachId)
      .gte("fecha", start)
      .lte("fecha", end)
      .order("fecha", { ascending: true })
      .order("hora", { ascending: true }),
    supabase
      .from("reservations")
      .select("fecha, hora, estado, asistencia")
      .gte("fecha", start)
      .lte("fecha", end),
  ]);

  if (slotsRes.error) {
    console.error("[agenda] getCoachClasses error:", slotsRes.error.message);
    return [];
  }

  // (fecha|hora) → # de asistencias confirmadas.
  const attended = new Map<string, number>();
  const isCancel = (s: string | null) => (s ?? "").toLowerCase().startsWith("cancel");
  const isAttended = (s: string | null) => (s ?? "").toLowerCase().startsWith("asist");
  for (const r of (resvRes.data ?? []) as Array<{
    fecha: string;
    hora: string;
    estado: string | null;
    asistencia: string | null;
  }>) {
    if (isAttended(r.asistencia) && !isCancel(r.estado)) {
      const k = `${r.fecha}|${r.hora}`;
      attended.set(k, (attended.get(k) ?? 0) + 1);
    }
  }

  return (slotsRes.data ?? []).map((s) => ({
    fecha: s.fecha as string,
    hora: s.hora as string,
    asistieron: attended.get(`${s.fecha}|${s.hora}`) ?? 0,
  }));
}
