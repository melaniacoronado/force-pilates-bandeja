"use server";

import { headers } from "next/headers";

import { createClient } from "@/lib/supabase/server";
import { isStaffEmail } from "@/lib/auth/allowlist";
import { safeNextPath } from "@/lib/auth/redirect";

export interface LoginResult {
  ok: boolean;
  message: string;
}

/**
 * Manda el magic link.
 *
 * Responde lo mismo para un correo del staff y para uno que no lo es: si
 * dijera "ese correo no tiene acceso", el formulario se volvería una forma de
 * averiguar quién trabaja en el estudio. El correo solo sale si el
 * destinatario está en `staff_emails`.
 */
export async function sendMagicLink(
  _prev: LoginResult | null,
  formData: FormData
): Promise<LoginResult> {
  const email = String(formData.get("email") ?? "").trim();

  const origin =
    headers().get("origin") ?? process.env.NEXT_PUBLIC_SITE_URL ?? "";
  const next = safeNextPath(String(formData.get("next") ?? ""), origin);

  const SENT = {
    ok: true,
    message: "Si ese correo tiene acceso, ya salió el enlace. Revisa tu bandeja.",
  } as const;

  if (!email || !email.includes("@")) {
    return { ok: false, message: "Escribe un correo válido." };
  }

  if (!(await isStaffEmail(email))) return SENT;

  const supabase = createClient();

  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      // Llegar aquí ya implica estar en staff_emails, así que si la cuenta de
      // Supabase todavía no existe se crea en este primer acceso.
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
