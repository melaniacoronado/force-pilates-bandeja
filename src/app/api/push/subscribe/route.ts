import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/auth/session";

/**
 * Estas dos rutas escriben en push_subscriptions con el service_role, y lo que
 * se guarda ahí decide a qué dispositivos salen las notificaciones — que
 * incluyen nombres de clientas. El middleware solo comprueba que HAYA sesión,
 * así que el chequeo de staff va aquí: con sesión válida pero sin estar en
 * staff_emails, alguien podría registrar su propio endpoint y recibir los
 * avisos del estudio.
 */
async function denyIfNotStaff(): Promise<NextResponse | null> {
  if (await getCurrentUser()) return null;
  return NextResponse.json({ error: "No autorizado" }, { status: 401 });
}

/**
 * Guarda (o actualiza) una PushSubscription enviada por el browser.
 * Body esperado:
 *   {
 *     endpoint: string,
 *     keys: { p256dh: string, auth: string }
 *   }
 *
 * El endpoint es único por dispositivo+navegador, así que lo usamos como clave
 * para upsert. Si Fátima vuelve a activar desde el mismo cel, no duplica.
 */
export async function POST(req: NextRequest) {
  const denied = await denyIfNotStaff();
  if (denied) return denied;

  let body: {
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad JSON" }, { status: 400 });
  }

  const endpoint = body.endpoint;
  const p256dh = body.keys?.p256dh;
  const auth = body.keys?.auth;

  if (!endpoint || !p256dh || !auth) {
    return NextResponse.json(
      { error: "Missing endpoint/keys" },
      { status: 400 }
    );
  }

  const userAgent = req.headers.get("user-agent") ?? null;
  const supabase = createServiceClient();

  const { error } = await supabase
    .from("push_subscriptions")
    .upsert(
      {
        endpoint,
        p256dh,
        auth,
        user_agent: userAgent,
        last_used_at: new Date().toISOString(),
      },
      { onConflict: "endpoint" }
    );

  if (error) {
    console.error("[push/subscribe] supabase error:", error);
    return NextResponse.json({ error: "DB error" }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}

/**
 * Permite que el browser des-suscriba si Fátima desactiva las notificaciones.
 * Body: { endpoint: string }
 */
export async function DELETE(req: NextRequest) {
  const denied = await denyIfNotStaff();
  if (denied) return denied;

  let body: { endpoint?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad JSON" }, { status: 400 });
  }

  if (!body.endpoint) {
    return NextResponse.json({ error: "Missing endpoint" }, { status: 400 });
  }

  const supabase = createServiceClient();
  const { error } = await supabase
    .from("push_subscriptions")
    .delete()
    .eq("endpoint", body.endpoint);

  if (error) {
    console.error("[push/subscribe] delete error:", error);
    return NextResponse.json({ error: "DB error" }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
