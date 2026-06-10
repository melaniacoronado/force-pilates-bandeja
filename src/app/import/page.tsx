/**
 * Página temporal /import (cleanup 2026-06-10).
 * ⚠️ Borrar src/app/import cuando termine la carga histórica.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

import ImportClient from "./import-client";

export default function ImportPage() {
  return (
    <main className="min-h-screen bg-background py-10">
      <ImportClient />
    </main>
  );
}
