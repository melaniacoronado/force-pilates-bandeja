import { LogOut } from "lucide-react";

import { getCurrentUser } from "@/lib/auth/session";

/**
 * Avatar con la inicial de quien entró + salir.
 *
 * Antes el header tenía una "F" fija escrita a mano, de cuando la app la usaba
 * solo Fátima y no había login. Ahora la inicial sale del correo de la sesión
 * y hay por dónde cerrarla.
 *
 * El botón es un <form> con POST en vez de un onClick: así funciona sin
 * JavaScript y evita subir un componente de cliente solo para esto.
 */
export async function UserMenu() {
  const user = await getCurrentUser();
  if (!user) return null;

  const initial = (user.email ?? "?").charAt(0).toUpperCase();

  return (
    <div className="flex items-center gap-1 ml-0.5">
      <div
        title={user.email ?? undefined}
        className="w-8 h-8 rounded-full bg-primary text-primary-foreground grid place-items-center font-bold text-[13px] shrink-0"
      >
        {initial}
      </div>

      <form action="/auth/signout" method="post">
        <button
          type="submit"
          aria-label="Cerrar sesión"
          title="Cerrar sesión"
          className="w-8 h-8 rounded-full grid place-items-center text-muted-foreground transition-colors hover:text-foreground hover:bg-secondary active:scale-95"
        >
          <LogOut className="w-[15px] h-[15px]" />
        </button>
      </form>
    </div>
  );
}
