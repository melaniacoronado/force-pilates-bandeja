/**
 * scripts/setup-sync-schedule.ts
 *
 * Crea (o reemplaza) un SCHEDULE de QStash que dispara el sync automático en las
 * horas vivas del estudio, golpeando POST /api/sync/scheduled con el secret en
 * el body.
 *
 * Por qué QStash y no vercel.json: el proyecto está en Vercel Hobby, donde los
 * cron jobs solo corren 1×/día. QStash es externo y permite cualquier frecuencia
 * (ya se usa para encadenar los ticks del sync).
 *
 * Ventana (decisión de Mel 2026-06-16): cada hora de 6–11 am y de 3–8 pm hora de
 * Monterrey; el resto del día SIN disparo automático. Son 12 corridas/día.
 *
 * OJO: QStash corre los crons en UTC (no soporta timezone). Nuevo León es UTC−6
 * fijo (sin horario de verano desde 2022), así que:
 *    6–11 am MX  → 12–17 UTC
 *    3–8 pm  MX  → 21–23 y 00–02 UTC
 * Si algún día MX vuelve a tener DST, recalcular estas horas.
 *
 * Idempotente: antes de crear, borra cualquier schedule existente que apunte al
 * mismo destino, así re-correrlo no deja duplicados.
 *
 * Cómo correrlo (una sola vez, desde la laptop con el .env.local de prod):
 *     npm run sync:schedule
 *   Para quitarlo:
 *     npm run sync:schedule -- remove
 *
 * Requiere en el entorno (.env.local):
 *   - QSTASH_TOKEN           (consola de Upstash → QStash)
 *   - QSTASH_URL             (opcional; endpoint regional, si aplica)
 *   - SYNC_BASE_URL          (URL de producción, ej. https://force-....vercel.app)
 *   - SYNC_SECRET            (el mismo que valida /api/sync/scheduled)
 */

import dotenv from "dotenv";
import path from "path";
import { Client as QStashClient } from "@upstash/qstash";

// Cargar .env.local (convención Next.js) primero; fallback a .env.
dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

// Minuto 0 de cada hora dentro de las ventanas del estudio, en UTC:
//   12-17 UTC = 6-11 am MX   |   21-23,0-2 UTC = 3-8 pm MX
// Total: 12 disparos/día.
const CRON_HOURLY = "0 12-17,21-23,0-2 * * *";

async function main() {
  const token = process.env.QSTASH_TOKEN;
  const baseUrl = process.env.SYNC_BASE_URL?.replace(/\/$/, "");
  const secret = process.env.SYNC_SECRET;
  const remove = process.argv.slice(2).includes("remove");

  if (!token) {
    console.error("✗ Falta QSTASH_TOKEN en el entorno (.env.local).");
    process.exit(1);
  }
  if (!baseUrl) {
    console.error("✗ Falta SYNC_BASE_URL (la URL de producción) en el entorno.");
    process.exit(1);
  }
  if (!secret && !remove) {
    console.error("✗ Falta SYNC_SECRET en el entorno.");
    process.exit(1);
  }

  const destination = `${baseUrl}/api/sync/scheduled`;
  const qstash = new QStashClient({
    token,
    ...(process.env.QSTASH_URL ? { baseUrl: process.env.QSTASH_URL } : {}),
  });

  // 1. Borrar schedules previos al MISMO destino (idempotencia).
  const existing = await qstash.schedules.list();
  const mine = existing.filter((s) => s.destination === destination);
  for (const s of mine) {
    await qstash.schedules.delete(s.scheduleId);
    console.log(`· schedule previo borrado: ${s.scheduleId} (cron="${s.cron}")`);
  }

  if (remove) {
    console.log(
      mine.length
        ? `✓ Listo. ${mine.length} schedule(s) eliminado(s). El sync automático queda APAGADO.`
        : "✓ No había schedules apuntando a ese destino. Nada que quitar."
    );
    return;
  }

  // 2. Crear el schedule horario.
  const res = await qstash.schedules.create({
    destination,
    cron: CRON_HOURLY,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret }),
    retries: 3,
  });

  console.log("✓ Schedule creado en QStash.");
  console.log(`  scheduleId : ${res.scheduleId}`);
  console.log(`  destino    : ${destination}`);
  console.log(`  cron (UTC) : ${CRON_HOURLY}`);
  console.log("  ventana    : 6-11 am y 3-8 pm hora MX · 12 corridas/día");
  console.log("\nEl primer disparo será en la próxima hora de la ventana.");
}

main().catch((e) => {
  console.error("✗ Error configurando el schedule:", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
