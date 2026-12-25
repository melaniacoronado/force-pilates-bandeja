import { FlaskConical } from "lucide-react";
import { IS_DEMO } from "@/lib/demo";

/** Aviso fijo del modo demo. No renderiza nada en operación normal. */
export function DemoBanner() {
  if (!IS_DEMO) return null;
  return (
    <div
      role="note"
      className="border-b border-primary/15 bg-primary/5 px-4 py-2 text-center text-[12px] font-medium text-foreground"
    >
      <FlaskConical
        aria-hidden="true"
        className="mr-1.5 inline-block h-3.5 w-3.5 align-[-2px] text-primary"
      />
      Modo demo: los pasos en FitTune son simulados.
    </div>
  );
}
