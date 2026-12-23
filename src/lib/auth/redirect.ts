/**
 * Normaliza el `next=` de los redirects post-login.
 *
 * El chequeo ingenuo —"empieza con / y no con //"— se puede burlar: los
 * navegadores normalizan la barra invertida a barra, así que `/\evil.com` sale
 * de esa comparación como ruta interna y llega al navegador como `//evil.com`,
 * que es una URL protocolo-relativa a otro dominio. Un atacante mandaría un
 * enlace de login con ese `next` y Fátima acabaría en una copia del panel
 * pidiéndole el correo otra vez.
 *
 * Resolver la URL y comparar el origen tampoco basta por sí solo: `/.//evil.com`
 * resuelve con el origen correcto, pero el parser colapsa el segmento `.` y
 * deja `pathname = "//evil.com"`. Devolver eso lo vuelve a dejar protocolo-
 * relativo en cuanto quien llama haga `new URL(next, request.url)`.
 *
 * Por eso se valida la cadena que se devuelve, ya normalizada, y no solo la
 * primera resolución.
 */
export function safeNextPath(
  raw: string | null | undefined,
  origin: string,
  fallback = "/bandeja"
): string {
  if (!raw) return fallback;

  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    return fallback;
  }

  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return fallback;
  }

  if (url.origin !== base.origin) return fallback;

  const path = `${url.pathname}${url.search}`;

  // La ruta normalizada tiene que seguir siendo interna por sí misma.
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) {
    return fallback;
  }

  // Y resolverla otra vez —como hará quien llame— tiene que seguir cayendo en
  // el mismo origen.
  try {
    if (new URL(path, base).origin !== base.origin) return fallback;
  } catch {
    return fallback;
  }

  return path;
}
