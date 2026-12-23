import { cache } from "react";

import { createServiceClient } from "@/lib/supabase/server";

/**
 * ¿Este correo es staff?
 *
 * La fuente de verdad es la tabla `staff_emails`, no una variable de entorno.
 * La razón: la app de Next.js no es la única puerta a los datos. La anon key va
 * en el bundle del browser, así que cualquiera puede pegarle directo a la API
 * REST de Supabase; una lista que solo vive aquí no protege esa ruta. Las
 * políticas RLS consultan la misma tabla vía is_staff(), de modo que Postgres y
 * la app autorizan con el mismo criterio.
 *
 * Se lee con el service_role porque `staff_emails` no tiene políticas: ni anon
 * ni authenticated la ven. Si fuera legible desde el cliente, la lista de
 * quién tiene acceso sería pública; si fuera escribible, cualquiera se daría
 * de alta solo.
 *
 * Falla cerrado: si la consulta truena, nadie es staff.
 */
export const isStaffEmail = cache(
  async (email: string | null | undefined): Promise<boolean> => {
    if (!email) return false;

    const supabase = createServiceClient();

    const { data, error } = await supabase
      .from("staff_emails")
      .select("email")
      .eq("email", email.trim().toLowerCase())
      .maybeSingle();

    if (error) {
      console.error("[auth] no se pudo verificar staff_emails:", error.message);
      return false;
    }

    return data !== null;
  }
);
