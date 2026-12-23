import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";

import { createClient } from "@/lib/supabase/server";
import { isStaffEmail } from "@/lib/auth/allowlist";
import { safeNextPath } from "@/lib/auth/redirect";

/**
 * Donde aterriza el magic link. Canjea el token por una sesión y deja las
 * cookies puestas.
 *
 * Acepta las dos formas en que Supabase puede devolver a alguien aquí, porque
 * dependen de cómo esté escrita la plantilla del correo:
 *
 *   1. ?code=…  — la plantilla por defecto apunta al endpoint de Supabase
 *      (/auth/v1/verify), que valida el token allá y redirige aquí con un
 *      código de autorización. Es el flujo PKCE: se cambia por sesión con
 *      exchangeCodeForSession. Requiere el code_verifier que se guardó en una
 *      cookie al pedir el enlace, asi que solo funciona en el MISMO navegador
 *      desde el que se pidió.
 *
 *   2. ?token_hash=…&type=…  — si la plantilla se edita para apuntar directo
 *      acá con {{ .TokenHash }}. Se verifica con verifyOtp, no depende de
 *      cookies previas y por eso funciona aunque el enlace se abra en otro
 *      dispositivo. Es la forma recomendada.
 *
 * La primera versión solo contemplaba la 2 y con la plantilla por defecto
 * respondía "el enlace ya se usó o expiró" a tokens perfectamente válidos.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;

  const next = safeNextPath(searchParams.get("next"), origin);
  const failure = new URL("/login?error=link-invalid", request.url);

  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;

  const supabase = createClient();

  let email: string | null | undefined;

  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error || !data.user) return NextResponse.redirect(failure);
    email = data.user.email;
  } else if (tokenHash && type) {
    const { data, error } = await supabase.auth.verifyOtp({
      type,
      token_hash: tokenHash,
    });
    if (error || !data.user) return NextResponse.redirect(failure);
    email = data.user.email;
  } else {
    return NextResponse.redirect(failure);
  }

  // Se revisa la lista también aquí: alguien pudo haber sido dado de alta en
  // Supabase por fuera (dashboard, invitación) sin estar autorizado.
  if (!(await isStaffEmail(email))) {
    await supabase.auth.signOut();
    return NextResponse.redirect(new URL("/login?error=not-allowed", request.url));
  }

  return NextResponse.redirect(new URL(next, request.url));
}
