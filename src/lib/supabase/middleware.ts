import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { isAllowedEmail } from "@/lib/auth/allowlist";

/**
 * Rutas que se sirven sin sesión.
 *
 * El webhook de WhatsApp y los endpoints de sync los llaman servicios externos
 * (Meta, QStash, el cron de Vercel), no un browser con cookies — se autentican
 * con su propio secreto compartido, no con la sesión de Supabase.
 */
const PUBLIC_PATHS = [
  "/login",
  "/auth",
  "/api/whatsapp/webhook",
  "/api/sync/cron",
  "/api/sync/scheduled",
  "/api/sync/tick",
];

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
}

/**
 * Refresca la sesión en cada request y bloquea lo que no sea público.
 *
 * Tiene que correr en middleware y no solo en las páginas: los Server
 * Components no pueden escribir cookies, así que el token refrescado se
 * perdería y Fátima tendría que volver a entrar cada hora.
 */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // getUser() y no getSession(): getSession lee la cookie y confía en ella,
  // getUser valida el token contra Supabase. En middleware, que es la frontera
  // de seguridad, la cookie no alcanza como fuente de verdad.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;

  if (!user && !isPublicPath(pathname)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    // Para devolver a Fátima a donde iba después de entrar.
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Segunda barrera: aunque alguien consiga una sesión válida de Supabase
  // (el proyecto acepta registros por default), solo los correos del staff
  // entran. La lista vive en ALLOWED_EMAILS.
  if (user && !isAllowedEmail(user.email) && !isPublicPath(pathname)) {
    await supabase.auth.signOut();
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.searchParams.set("error", "not-allowed");
    return NextResponse.redirect(loginUrl);
  }

  // Ya hay sesión y entra a /login → directo a la bandeja.
  if (user && pathname === "/login") {
    const target = request.nextUrl.clone();
    target.pathname = "/bandeja";
    target.search = "";
    return NextResponse.redirect(target);
  }

  return response;
}
