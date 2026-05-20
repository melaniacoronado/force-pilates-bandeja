import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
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
  return (
    <html lang="es" className={plusJakarta.variable}>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('theme');if(t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark')}}catch(e){}})()`,
          }}
        />
      </head>
      <body className="font-sans">
        {children}
        <BottomNav />
        <Toaster position="bottom-right" richColors />
      </body>
    </html>
  );
}
