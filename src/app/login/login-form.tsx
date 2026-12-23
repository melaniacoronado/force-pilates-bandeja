"use client";

import { useFormState, useFormStatus } from "react-dom";
import { Mail, Loader2, CheckCircle2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { sendMagicLink, type LoginResult } from "./actions";

function SubmitButton() {
  const { pending } = useFormStatus();

  return (
    <Button type="submit" className="w-full h-11" disabled={pending}>
      {pending ? (
        <>
          <Loader2 className="w-4 h-4 animate-spin" />
          Enviando…
        </>
      ) : (
        <>
          <Mail className="w-4 h-4" />
          Enviarme el enlace
        </>
      )}
    </Button>
  );
}

export function LoginForm({ next }: { next: string }) {
  const [state, formAction] = useFormState<LoginResult | null, FormData>(
    sendMagicLink,
    null
  );

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="next" value={next} />

      <div className="space-y-2">
        <Label htmlFor="email">Correo</Label>
        <Input
          id="email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="tu@correo.com"
          required
          // text-base = 16px para que iOS Safari no haga auto-zoom al enfocar.
          className="h-11 text-base"
        />
      </div>

      <SubmitButton />

      {state && (
        <p
          role="status"
          aria-live="polite"
          className={`flex items-start gap-2 text-[13px] leading-relaxed ${
            state.ok ? "text-success" : "text-destructive"
          }`}
        >
          {state.ok && <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />}
          {state.message}
        </p>
      )}
    </form>
  );
}
