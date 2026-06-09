/**
 * /api/cron/sync-clients
 * Endpoint que dispara la sincronización nocturna de clientes FitTune → app.
 *
 * Lo llama el cron de Vercel (ver vercel.json). Vercel Cron manda el header
 * `Authorization: Bearer ${CRON_SECRET}` automáticamente cuando la env var
 * CRON_SECRET está seteada. Validamos ese secreto para que el endpoint no sea
 * disparable por cualquiera que conozca la URL.
 *
 * Elegimos Vercel Cron (y no un scheduled task de Cowork) para que la corrida
 * nocturna no dependa de que la compu de Mel esté prendida.
 */

import { NextRequest, NextResponse } from "next/server";
import { runClientsSync } from "@/lib/fitune/run-clients-sync";

// Browserbase + FitTune son lentos: hasta 60s (máximo del plan Hobby de Vercel).
export const maxDuration = 60;
export const dynamic = "force-dynamic";

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  // Si no hay secreto configurado, no exponemos el endpoint.
  if (!secret) return false;

  const auth = req.headers.get("authorization");
  if (auth === `Bearer ${secret}`) return true;

  // Permitir también ?token= para pruebas manuales desde el navegador.
  const token = req.nextUrl.searchParams.get("token");
  return token === secret;
}

async function handle(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const summary = await runClientsSync("scheduled");
  return NextResponse.json(summary, { status: summary.ok ? 200 : 500 });
}

export async function GET(req: NextRequest) {
  return handle(req);
}

export async function POST(req: NextRequest) {
  return handle(req);
}
