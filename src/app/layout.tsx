import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import { cookies } from "next/headers";
import { Toaster } from "sonner";
import { BottomNav } from "@/components/bottom-nav";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-sans",
  weight: ["400", "500", "600", "700", "800"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "FORCE — Bandeja de acciones",
  description: "Bandeja de reservas y acciones de Force Pilates Studio",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "FORCE",
    statusBarStyle: "default",
  },
  icons: {
    icon: "/icon-192.png",
    apple: "/icon-192.png",
  },
};

/**
 * Viewport — bloqueamos el zoom para evitar dos problemas en iOS Safari:
 *
 * 1. Auto-zoom al picar un input. iOS Safari zooma cuando un input tiene
 *    font-size < 16px (para que el usuario "lea mejor lo que escribe"). Las
 *    cards de la bandeja usan inputs de 13px y se sentía agresivo en mobile.
 *    Con `maximumScale: 1` + `userScalable: false`, iOS desactiva ese
 *    comportamiento de auto-zoom.
 *
 * 2. Pinch-zoom accidental durante swipe. Cuando Fátima desliza una card
 *    rápido, a veces iOS interpreta el gesto como pinch y zoomea la página.
 *    Mismo flag lo bloquea.
 *
 * Trade-off: usuarios con baja visión no pueden hacer pinch-zoom. Para una
 * PWA de productividad de un solo usuario (Fátima) con texto ya grande, el
 * trade vale la pena. El browser zoom de desktop (Cmd/Ctrl + +) sigue
 * funcionando porque solo controla touch.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: "#111184",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Fuente de verdad del tema = cookie. Renderizamos la clase `dark` desde el
  // servidor para que React la incluya en su render y NO la borre al
  // re-renderizar (refresh / navegación), y para evitar el flash.
  const theme = cookies().get("theme")?.value;
  const htmlClass = `${plusJakarta.variable}${theme === "dark" ? " dark" : ""}`;

  return (
    <html lang="es" className={htmlClass} suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            // Fallback para la PRIMERA visita (sin cookie aún): respeta la
            // preferencia del sistema. Si hay cookie, el server ya puso la clase.
            __html: `(function(){try{var m=document.cookie.match(/(?:^|; )theme=(dark|light)/);var ls=localStorage.getItem('theme');var t=m?m[1]:ls;if(!m&&(ls==='dark'||ls==='light')){document.cookie='theme='+ls+'; path=/; max-age=31536000; SameSite=Lax'}if(t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark')}else if(t==='light'){document.documentElement.classList.remove('dark')}}catch(e){}})()`,
          }}
        />
      </head>
      <body className="font-sans">
        {children}
        <BottomNav />
        <Toaster
          position="bottom-center"
          duration={6000}
          gap={10}
          // Sube el toast por encima de la barra de navegación fija (respeta el
          // safe-area del iPhone) para que no quede tapado.
          offset={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 84px)" }}
          mobileOffset={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 84px)" }}
          // Toast a la medida del look & feel de Force: tarjeta translúcida con
          // blur, borde sutil y esquinas suaves — en lugar del blanco default de
          // sonner. Sin richColors (no fondos verdes/rojos duros) ni closeButton
          // (la X se sentía clunky); los toasts se autocierran y los íconos de
          // tipo (spinner / check / error) ya comunican el estado.
          toastOptions={{
            style: {
              background: "hsl(var(--card) / 0.92)",
              color: "hsl(var(--foreground))",
              border: "1px solid hsl(var(--border) / 0.6)",
              borderRadius: "14px",
              backdropFilter: "blur(16px)",
              WebkitBackdropFilter: "blur(16px)",
              boxShadow:
                "0 10px 34px -14px hsl(var(--foreground) / 0.30), 0 1px 0 0 hsl(var(--background) / 0.5) inset",
              fontSize: "13.5px",
              fontWeight: 500,
              padding: "11px 15px",
            },
          }}
        />
      </body>
    </html>
  );
}
