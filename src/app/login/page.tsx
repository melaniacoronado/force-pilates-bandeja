import Image from "next/image";
import { AlertCircle } from "lucide-react";

import { LoginForm } from "./login-form";

export const metadata = {
  title: "FORCE — Acceso",
};

const ERRORS: Record<string, string> = {
  "not-allowed": "Esa cuenta no tiene acceso al panel.",
  "link-invalid": "El enlace ya se usó o expiró. Pide uno nuevo.",
};

export default function LoginPage({
  searchParams,
}: {
  searchParams: { next?: string; error?: string };
}) {
  // Solo rutas internas: un `next` con http(s) o `//` dejaría que un enlace
  // de fuera rebotara a Fátima a otro dominio después de entrar.
  const raw = searchParams.next ?? "/bandeja";
  const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/bandeja";

  const error = searchParams.error ? ERRORS[searchParams.error] : null;

  return (
    <main className="min-h-dvh grid place-items-center px-6 py-12">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center text-center mb-8">
          <div className="w-14 h-14 rounded-full overflow-hidden bg-black ring-2 ring-primary/20 mb-4">
            <Image
              src="/logo_force.png"
              alt="Force Pilates Studio"
              width={56}
              height={56}
              priority
              className="w-full h-full object-cover"
            />
          </div>
          <h1 className="text-2xl font-extrabold tracking-[-0.02em]">
            Force <span className="text-primary font-semibold">Studio</span>
          </h1>
          <p className="text-[13px] text-muted-foreground mt-1.5">
            Bandeja de acciones · acceso del staff
          </p>
        </div>

        <div className="rounded-2xl border border-border/60 bg-card p-6 shadow-sm">
          {error && (
            <p className="flex items-start gap-2 text-[13px] text-destructive mb-4">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              {error}
            </p>
          )}

          <LoginForm next={next} />
        </div>

        <p className="text-[12px] text-muted-foreground text-center mt-5 leading-relaxed">
          Te llega un enlace de un solo uso al correo. No hay contraseña que
          recordar ni que se pueda filtrar.
        </p>
      </div>
    </main>
  );
}
