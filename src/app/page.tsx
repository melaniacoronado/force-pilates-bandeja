import Link from "next/link";

export default function HomePage() {
  return (
    <main className="container mx-auto max-w-3xl px-6 py-20">
      <div className="flex items-center gap-3 mb-8">
        <div className="w-10 h-10 rounded-full bg-primary text-primary-foreground grid place-items-center font-bold tracking-wider">
          F
        </div>
        <div>
          <div className="font-serif text-2xl text-primary tracking-wide">FORCE</div>
          <div className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Pilates Studio
          </div>
        </div>
      </div>

      <h1 className="font-serif text-5xl text-foreground leading-tight mb-3">
        Hola, <em className="text-primary not-italic font-serif italic">Fátima</em>
      </h1>
      <p className="text-muted-foreground mb-10 max-w-xl">
        Bienvenida a la bandeja de acciones de Force. Reenvía tus mensajes de
        WhatsApp e Instagram al bot y aquí confirmas con un click.
      </p>

      <div className="flex flex-col gap-3">
        <Link
          href="/bandeja"
          className="inline-flex items-center justify-center bg-primary text-primary-foreground px-5 py-3 rounded-lg font-medium hover:bg-primary/90 transition w-fit"
        >
          Ir a bandeja →
        </Link>
        <p className="text-xs text-muted-foreground">
          Esta página irá a la bandeja real una vez conectado Supabase.
        </p>
      </div>

      <div className="mt-16 p-5 rounded-xl bg-primary-tint border border-primary-soft text-sm">
        <strong className="text-primary">Setup pendiente:</strong> revisa el README
        para configurar Supabase, Anthropic API y WhatsApp Business API antes de
        usar la bandeja en producción.
      </div>
    </main>
  );
}
