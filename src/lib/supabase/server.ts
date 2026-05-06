import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/**
 * Cliente de Supabase para Server Components y Route Handlers (lado del usuario).
 * Usa la anon key + cookies — respeta RLS.
 */
export function createClient() {
  const cookieStore = cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Server Component sin auth context — ignorar.
          }
        },
      },
    }
  );
}

/**
 * Cliente "admin" usando service_role.
 * Bypass RLS — solo se usa en webhooks server-to-server (WhatsApp, ejecutor FitTune).
 * NUNCA exponer al browser.
 */
import { createClient as createPlainClient } from "@supabase/supabase-js";

export function createServiceClient() {
  return createPlainClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}
