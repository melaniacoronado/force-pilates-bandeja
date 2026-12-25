import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "FORCE — Aviso de privacidad",
  description: "Cómo usa Force Pilates Studio los datos de sus reservas",
};

const CONTACTO = "https://www.instagram.com/forcepilatesstudio/";

/** Pública a propósito (ver PUBLIC_PATHS): Meta y las clientas la leen sin sesión. */
export default function PrivacidadPage() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-12 text-[15px] leading-relaxed">
      <h1 className="text-2xl font-extrabold tracking-[-0.02em]">
        Aviso de privacidad
      </h1>
      <p className="mt-1.5 text-[13px] text-muted-foreground">
        Force Pilates Studio · Última actualización: 25 de diciembre de 2026
      </p>

      <p className="mt-6">
        Esta aplicación es una herramienta interna de Force Pilates Studio, en
        Monterrey, México. El equipo del estudio la usa para registrar
        clientas, paquetes y reservas.
      </p>

      <Section title="Qué datos usamos">
        <ul className="list-disc space-y-1 pl-5">
          <li>Nombre, correo y teléfono.</li>
          <li>Paquetes, pagos registrados, reservas y asistencia.</li>
          <li>
            Los mensajes enviados al número de WhatsApp de la aplicación. Las
            notas de voz se convierten a texto y guardamos la transcripción, no
            el audio.
          </li>
          <li>El correo de las personas del equipo que inician sesión.</li>
        </ul>
        <p>No pedimos ni guardamos números de tarjeta.</p>
      </Section>

      <Section title="Para qué los usamos">
        <p>
          Para dar de alta clientas, asignar paquetes, registrar reservas y
          avisar al equipo cuando hay algo pendiente. Una persona del equipo
          revisa cada solicitud antes de registrarla. No vendemos datos ni los
          usamos para publicidad.
        </p>
      </Section>

      <Section title="Con quién se comparten">
        <p>Solo con los servicios que hacen funcionar la aplicación:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>WhatsApp (Meta), para recibir los mensajes.</li>
          <li>Google Gemini, para interpretar mensajes y notas de voz.</li>
          <li>FitTune, la plataforma de reservas del estudio.</li>
          <li>
            Proveedores de alojamiento, base de datos, automatización y
            notificaciones.
          </li>
        </ul>
        <p>Algunos de ellos pueden procesar los datos fuera de México.</p>
      </Section>

      <Section title="Cuánto tiempo los guardamos">
        <p>
          Mientras hagan falta para dar el servicio y llevar el historial del
          estudio, o hasta que se solicite su eliminación, salvo que la ley
          obligue a conservarlos.
        </p>
      </Section>

      <Section title="Tus derechos y cómo borrar tus datos">
        <p>
          Puedes pedir acceso a tus datos, corregirlos, eliminarlos u oponerte a
          su uso. Escríbenos por mensaje directo a{" "}
          <a
            href={CONTACTO}
            className="font-semibold text-primary underline underline-offset-2"
          >
            @forcepilatesstudio
          </a>{" "}
          con tu nombre y el correo que registraste en el estudio.
        </p>
      </Section>
    </main>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-8 space-y-3">
      <h2 className="text-[17px] font-bold">{title}</h2>
      {children}
    </section>
  );
}
