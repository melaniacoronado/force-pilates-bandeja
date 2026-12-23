import type { NextRequest } from "next/server";

import { updateSession } from "@/lib/supabase/middleware";

export async function middleware(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Todo menos los archivos estáticos y los assets de la PWA. El service
     * worker y el manifest tienen que servirse sin sesión o el navegador no
     * puede instalar la app ni arrancarla offline.
     */
    "/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.webmanifest|.*\\.(?:png|jpg|jpeg|gif|svg|ico|webp)$).*)",
  ],
};
