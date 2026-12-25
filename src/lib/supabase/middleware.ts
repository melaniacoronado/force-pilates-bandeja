import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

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
  "/privacidad",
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
 * Refresca la sesión en cada request y manda a /login lo que no sea público.
 *
 * Tiene que correr en middleware y no solo en las páginas: los Server
 * Components no pueden escribir cookies, así que el token refrescado se
 * perdería y Fátima tendría que volver a entrar cada hora.
 *
 * Aquí solo se comprueba que HAYA sesión. Si el correo es de staff lo deciden
 * `getCurrentUser()` en cada página y las políticas RLS en la base — ambos
 * consultan la tabla staff_emails, y hacer esa consulta en cada request del
 * middleware (incluidos assets y navegaciones) sería pagarla de más.
 *
 * CONTRATO, porque la diferencia importa: pasar por aquí significa "trae una
 * sesión", no "es staff". Cualquier ruta nueva bajo /api que lea o escriba
 * datos del estudio tiene que llamar a getCurrentUser() ella misma, como hacen
 * /api/parse y /api/push/subscribe. Las páginas lo obtienen vía requireUser(),
 * y todo lo que pase por RLS lo obtiene de is_staff() en la base.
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

  // Ya hay sesión y entra a /login → directo a la bandeja.
  if (user && pathname === "/login") {
    const target = request.nextUrl.clone();
    target.pathname = "/bandeja";
    target.search = "";
    return NextResponse.redirect(target);
  }

  return response;
}
