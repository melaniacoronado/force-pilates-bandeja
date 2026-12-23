/**
 * Lista de correos con acceso al panel.
 *
 * Un proyecto de Supabase acepta registros de cualquier correo por default, así
 * que "tener sesión válida" no basta como autorización: sin esta lista, quien
 * pidiera un magic link a su propio correo entraría a ver las clientas del
 * estudio. La lista se compara siempre en minúsculas y sin espacios.
 *
 * Formato: ALLOWED_EMAILS="fatima@ejemplo.com,melania@ejemplo.com"
 */
export function allowedEmails(): string[] {
  return (process.env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowedEmail(email: string | null | undefined): boolean {
  if (!email) return false;

  const list = allowedEmails();

  // Sin lista configurada no se deja pasar a nadie. Fallar cerrado y no
  // abierto: una variable de entorno que se olvidó en Vercel no debe
  // convertirse en un panel público.
  if (list.length === 0) return false;

  return list.includes(email.trim().toLowerCase());
}
