import { NextResponse, type NextRequest } from "next/server";

import { createClient } from "@/lib/supabase/server";

/**
 * POST /auth/signout
 *
 * POST y no GET a propósito: con GET, cualquier `<img src="/auth/signout">` en
 * un correo cerraría la sesión de Fátima a media jornada.
 */
export async function POST(request: NextRequest) {
  const supabase = createClient();
  await supabase.auth.signOut();

  return NextResponse.redirect(new URL("/login", request.url), {
    status: 303,
  });
}
