import { cache } from "react";
import { redirect } from "next/navigation";
import type { User } from "@supabase/supabase-js";

import { createClient } from "@/lib/supabase/server";
import { isStaffEmail } from "@/lib/auth/allowlist";

/**
 * Usuario de la sesión actual, o null si no hay o no es staff.
 *
 * Envuelto en `cache` para que varios llamados dentro del mismo render (la
 * página + el header + un par de actions) compartan una sola verificación en
 * lugar de pegarle a Supabase una vez por componente.
 */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const supabase = createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  // Tener sesión válida no es estar autorizado: el proyecto puede aceptar
  // registros. La lista de staff vive en la base, junto a los datos que protege.
  if (!(await isStaffEmail(user.email))) return null;

  return user;
});

/**
 * Para Server Components: exige sesión o manda a /login.
 */
export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/**
 * Para Server Actions.
 *
 * El middleware ya bloquea la navegación, pero un Server Action es un POST a
 * un endpoint que se puede invocar directo, sin pasar por la página. Cada
 * action que lee o escribe datos del estudio llama a esto primero: si el
 * middleware se rompe o cambia el matcher, la autorización sigue en pie.
 *
 * Lanza en vez de redirigir porque las actions devuelven un resultado al
 * cliente, no una navegación.
 */
export async function requireUserInAction(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) throw new Error("No autorizado — inicia sesión de nuevo.");
  return user;
}
