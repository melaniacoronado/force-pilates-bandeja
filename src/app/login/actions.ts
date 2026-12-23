"use server";

import { headers } from "next/headers";

import { createClient } from "@/lib/supabase/server";
import { isAllowedEmail } from "@/lib/auth/allowlist";

export interface LoginResult {
  ok: boolean;
  message: string;
}

/**
 * Manda el magic link.
 *
 * Responde lo mismo para un correo del staff y para uno que no está en la
 * lista: si dijera "ese correo no tiene acceso", el formulario se volvería una
 * forma de averiguar quién trabaja en el estudio. El correo solo sale si el
 * destinatario está en ALLOWED_EMAILS.
 */
export async function sendMagicLink(
  _prev: LoginResult | null,
  formData: FormData
): Promise<LoginResult> {
  const email = String(formData.get("email") ?? "").trim();
  const next = String(formData.get("next") ?? "/bandeja");

  const SENT = {
    ok: true,
    message: "Si ese correo tiene acceso, ya salió el enlace. Revisa tu bandeja.",
  } as const;

  if (!email || !email.includes("@")) {
    return { ok: false, message: "Escribe un correo válido." };
  }

  if (!isAllowedEmail(email)) return SENT;

  const supabase = createClient();
  const origin = headers().get("origin") ?? process.env.NEXT_PUBLIC_SITE_URL ?? "";

  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      // Solo entra quien ya está en la lista, así que no hace falta que
      // Supabase cree cuentas nuevas desde aquí.
      shouldCreateUser: true,
      emailRedirectTo: `${origin}/auth/confirm?next=${encodeURIComponent(next)}`,
    },
  });

  if (error) {
    return {
      ok: false,
      message: `No se pudo enviar el enlace: ${error.message}`,
    };
  }

  return SENT;
}
