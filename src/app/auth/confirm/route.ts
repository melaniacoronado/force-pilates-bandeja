import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";

import { createClient } from "@/lib/supabase/server";
import { isAllowedEmail } from "@/lib/auth/allowlist";

/**
 * GET /auth/confirm?token_hash=…&type=email&next=/bandeja
 *
 * Donde aterriza el magic link. Canjea el token por una sesión y deja las
 * cookies puestas.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;

  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;

  const rawNext = searchParams.get("next") ?? "/bandeja";
  const next =
    rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/bandeja";

  const failure = new URL("/login?error=link-invalid", request.url);

  if (!tokenHash || !type) return NextResponse.redirect(failure);

  const supabase = createClient();

  const { data, error } = await supabase.auth.verifyOtp({
    type,
    token_hash: tokenHash,
  });

  if (error || !data.user) return NextResponse.redirect(failure);

  // Se revisa la lista también aquí: alguien pudo haber sido dado de alta en
  // Supabase por fuera (dashboard, registro directo) sin estar autorizado.
  if (!isAllowedEmail(data.user.email)) {
    await supabase.auth.signOut();
    return NextResponse.redirect(new URL("/login?error=not-allowed", request.url));
  }

  return NextResponse.redirect(new URL(next, request.url));
}
