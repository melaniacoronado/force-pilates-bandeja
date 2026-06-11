/**
 * Catálogo de Force Pilates Studio.
 * Es la única fuente de verdad usada por el parser y validaciones.
 * Cuando se agreguen clases o paquetes, basta con tocar este archivo.
 */

export const PACKAGES = [
  "Sesión Prueba",
  "1 Sesión",
  "4 Sesiones",
  "8 Sesiones",
  "12 Sesiones",
  "16 Sesiones",
  "Ilimitado",
] as const;
export type Package = (typeof PACKAGES)[number];

/**
 * Precio default por paquete (MXN). Fuente: lista vigente Mel/Fátima 2026-05-27.
 *
 * Usado para:
 *  - Autopoblar el input "Precio" en /bandeja cuando Fátima elige paquete.
 *  - Autopoblar `parsed_data.precio` cuando el mensaje trae paquete pero
 *    no precio (ver `applyDefaultPrice` en parser.ts).
 *
 * Si Force cambia precios, basta tocar este objeto. Si Fátima cobra distinto
 * para un cliente puntual, ella sobreescribe el input — el form respeta
 * valores custom (ver `MembresiaForm` en action-card.tsx).
 */
export const PACKAGE_PRICES: Record<Package, number> = {
  "Sesión Prueba": 150,
  "1 Sesión":      250,
  "4 Sesiones":   1000,
  "8 Sesiones":   1800,
  "12 Sesiones":  2700,
  "16 Sesiones":  3400,
  "Ilimitado":    4000,
} as const;

/** Helper tolerante: acepta string genérico, devuelve null si no hay match. */
export function getDefaultPrice(paquete: string | null | undefined): number | null {
  if (!paquete) return null;
  return PACKAGE_PRICES[paquete as Package] ?? null;
}

/** Set de todos los precios default — útil para detectar overrides custom. */
export const DEFAULT_PRICE_SET: ReadonlySet<number> = new Set(
  Object.values(PACKAGE_PRICES)
);

/**
 * Aliases informales que la gente usa al referirse a un paquete oficial.
 * Mapea variantes en minúsculas/sin acentos a un nombre canónico de PACKAGES.
 *
 * Reglas de matching:
 *  - case-insensitive
 *  - acentos opcionales (se normalizan al comparar)
 *  - solo se aplica si el match es de palabra clave clara (no fuzzy)
 *
 * Hoy: "Sesión Prueba" acepta "clase prueba", "sesión prueba", "sesion prueba",
 * "clase de prueba" (como aparece en FitTune) y "prueba" a secas.
 *
 * Si se agregan aliases para otros paquetes (ej: "ilimi" → "Ilimitado"),
 * agregar acá y la lógica del prompt + normalizador los toma sin más cambios.
 */
export const PACKAGE_ALIASES: ReadonlyArray<{
  canonical: Package;
  patterns: ReadonlyArray<string>;
}> = [
  {
    canonical: "Sesión Prueba",
    patterns: [
      "sesion prueba",
      "sesión prueba",
      "clase prueba",
      "clase de prueba",
      "prueba",
    ],
  },
];

/** Quita acentos + lowercase + colapsa espacios. Para comparar texto libre. */
function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Si `input` (típicamente `paquete` o `paquete_raw` del parser) coincide con
 * algún alias conocido, devuelve el nombre canónico de PACKAGES. Si ya viene
 * un nombre canónico exacto, también lo devuelve. Si no hay match, null.
 *
 * Usado tanto en el parser (post-process del LLM) como en cualquier lugar
 * donde recibamos texto libre de paquete que queramos consolidar.
 */
export function normalizePackageName(
  input: string | null | undefined
): Package | null {
  if (!input) return null;
  const raw = input.trim();
  if (!raw) return null;

  // 1. Match canónico directo (case-insensitive).
  const lower = raw.toLowerCase();
  const canonical = PACKAGES.find((p) => p.toLowerCase() === lower);
  if (canonical) return canonical;

  // 2. Match por alias normalizado.
  const norm = normalizeText(raw);
  for (const { canonical, patterns } of PACKAGE_ALIASES) {
    if (patterns.some((p) => normalizeText(p) === norm)) {
      return canonical;
    }
  }

  // 3. Fallback contains "prueba" — Force solo tiene un paquete con esa
  // palabra (Sesión Prueba), así que cualquier mención de "prueba" como
  // intent de paquete cae acá. NO aplica si el texto ya menciona un
  // paquete de sesiones múltiples ("8 sesiones de prueba" no es Sesión Prueba).
  if (/\bprueba\b/.test(norm) && !/\d+\s*sesion/.test(norm)) {
    return "Sesión Prueba";
  }

  return null;
}

export const CLASSES = [
  "Buns of Steel",
  "Upper Body",
  "Fire Up",
  "Mat Pilates",
  "Breathe & Stretch",
  "Shuffle",
] as const;
export type ClassType = (typeof CLASSES)[number];

/**
 * TODOS los métodos de pago válidos en la BD (debe coincidir con el enum
 * `payment_method` en Supabase). Úsalo solo para tipar — no para listas en UI.
 */
export const ALL_PAYMENT_METHODS = [
  "Transferencia",
  "Efectivo",
  "Tarjeta",
] as const;
export type PaymentMethod = (typeof ALL_PAYMENT_METHODS)[number];

/**
 * Métodos de pago expuestos a Fátima en /bandeja y al parser de IA.
 * "Tarjeta" se omite a propósito: solo se usa para inserts manuales
 * (back-office), nunca se selecciona desde la bandeja.
 */
export const PAYMENT_METHODS = [
  "Transferencia",
  "Efectivo",
] as const satisfies readonly PaymentMethod[];

/**
 * Subset estrecho: lo que la UI y el parser realmente manejan.
 * Tipa formularios, payloads del bandeja y el executor de FitTune.
 */
export type UiPaymentMethod = (typeof PAYMENT_METHODS)[number];

export const CHANNELS = ["whatsapp", "instagram"] as const;
export type Channel = (typeof CHANNELS)[number];

export const ACTION_TYPES = ["cliente", "membresia", "reserva", "combo"] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/** Vigencia estándar de cualquier paquete (1 mes desde fecha de compra). */
export const PACKAGE_VALIDITY_DAYS = 30;

/**
 * Horario semanal de Force — la clase del día es fija.
 * Índice: 0=Domingo, 1=Lunes, ... 6=Sábado (mismo orden que Date.getDay()).
 * Domingo es `null` porque el estudio no abre.
 *
 * Si se cambia el horario semanal (ej: se mueve Fire Up a otro día), basta
 * con tocar este array — el parser y la UI lo leen de aquí.
 */
export const WEEKLY_SCHEDULE: readonly (ClassType | null)[] = [
  null,                // Domingo — cerrado
  "Buns of Steel",     // Lunes
  "Upper Body",        // Martes
  "Fire Up",           // Miércoles
  "Mat Pilates",       // Jueves
  "Breathe & Stretch", // Viernes
  "Shuffle",           // Sábado
] as const;

/**
 * Dado un string YYYY-MM-DD, devuelve la clase de Force que toca ese día
 * de la semana (o null si es domingo / fecha inválida).
 *
 * Importante: parsea componentes manualmente para evitar el bug de
 * `new Date("2026-05-15")` que se interpreta como UTC y termina dando el día
 * anterior en zonas como CDMX (UTC-6). Acá usamos el constructor con (y,m,d)
 * que sí toma local time.
 */
export function inferClassByWeekday(isoDate: string): ClassType | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const [, y, m, d] = match;
  const local = new Date(Number(y), Number(m) - 1, Number(d));
  if (Number.isNaN(local.getTime())) return null;
  return WEEKLY_SCHEDULE[local.getDay()] ?? null;
}

/** Nombre del día de la semana en español, para warnings legibles. */
const WEEKDAY_LABEL = [
  "domingo",
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábado",
] as const;

export function weekdayLabel(isoDate: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const [, y, m, d] = match;
  const local = new Date(Number(y), Number(m) - 1, Number(d));
  if (Number.isNaN(local.getTime())) return null;
  return WEEKDAY_LABEL[local.getDay()];
}

/**
 * Horarios reales de Force por día de la semana (índice = Date.getDay()).
 * Domingo cerrado.
 *
 * Lun–Jue tienen el mismo set. Viernes corre las tardes 1h antes (16:00
 * en vez de 17:00 base). Sábado solo dos slots de mañana.
 *
 * Si cambian horarios, modificar este array — el parser y la UI lo leen
 * de aquí.
 */
const WEEKDAY_HOURS = [
  "07:15", "08:15", "09:15", "10:15",
  "17:00", "18:00", "19:00", "20:00",
] as const;
const FRIDAY_HOURS = [
  "07:15", "08:15", "09:15", "10:15",
  "16:00", "17:00", "18:00", "19:00",
] as const;
const SATURDAY_HOURS = ["10:00", "11:00"] as const;

export const WEEKLY_HOURS: readonly (readonly string[] | null)[] = [
  null,           // Domingo — cerrado
  WEEKDAY_HOURS,  // Lunes
  WEEKDAY_HOURS,  // Martes
  WEEKDAY_HOURS,  // Miércoles
  WEEKDAY_HOURS,  // Jueves
  FRIDAY_HOURS,   // Viernes
  SATURDAY_HOURS, // Sábado
] as const;

export function getDaySchedule(isoDate: string): readonly string[] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const [, y, m, d] = match;
  const local = new Date(Number(y), Number(m) - 1, Number(d));
  if (Number.isNaN(local.getTime())) return null;
  return WEEKLY_HOURS[local.getDay()] ?? null;
}

/**
 * Toma una hora parsed por Gemini ("HH:mm") y un día (YYYY-MM-DD), y la
 * "snapea" al horario real de Force.
 *
 * Reglas:
 * 1. Si la hora ya coincide exacto con un slot del día → no toca.
 * 2. Si la hora del día (HH) coincide con un slot pero los minutos no
 *    → snap a ese slot (el más cercano por minutos si hay varios).
 *    Ej: "09:00" en lunes → no hay 09:00 pero sí 09:15 (única con HH=09) → snap.
 * 3. Si ningún slot comparte la HH → no se puede snapear → flag para warning.
 *
 * `snapped` indica si hubo cambio (true) o no (false).
 * `matched` indica si se logró match (false → la hora no aplica para ese día).
 */
export function snapHourToSchedule(
  isoDate: string,
  hora: string
): { resolved: string; snapped: boolean; matched: boolean } {
  const schedule = getDaySchedule(isoDate);
  // Si no hay horario (domingo o fecha inválida), no hay nada que snapear.
  if (!schedule || schedule.length === 0) {
    return { resolved: hora, snapped: false, matched: true };
  }

  const horaMatch = /^(\d{1,2}):(\d{2})$/.exec(hora);
  if (!horaMatch) {
    return { resolved: hora, snapped: false, matched: true };
  }

  const inputHH = Number(horaMatch[1]);
  const inputMM = Number(horaMatch[2]);
  const normalized = `${String(inputHH).padStart(2, "0")}:${String(inputMM).padStart(2, "0")}`;

  // 1. Match exacto
  if (schedule.includes(normalized)) {
    return { resolved: normalized, snapped: false, matched: true };
  }

  // 2. Match por HH (mismo número de hora, distintos minutos)
  const sameHour = schedule.filter((s) => Number(s.split(":")[0]) === inputHH);
  if (sameHour.length === 1) {
    return { resolved: sameHour[0], snapped: true, matched: true };
  }
  if (sameHour.length > 1) {
    // Más cercano por diferencia absoluta de minutos.
    const closest = sameHour.reduce<{ hora: string; diff: number }>(
      (best, s) => {
        const sm = Number(s.split(":")[1]);
        const diff = Math.abs(sm - inputMM);
        return diff < best.diff ? { hora: s, diff } : best;
      },
      { hora: sameHour[0], diff: Number.POSITIVE_INFINITY }
    );
    return { resolved: closest.hora, snapped: true, matched: true };
  }

  // 3. Ninguna HH del schedule coincide.
  return { resolved: hora, snapped: false, matched: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// CAPACIDAD POR CLASE / SLOT (para la agenda: barra de "lleno")
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Cuántos lugares tiene cada clase. Mel indicó que VARÍA por clase, así que esto
 * es configurable en capas (la más específica gana):
 *   1. CAPACITY_BY_SLOT[weekday][hora]  → un slot puntual
 *   2. CAPACITY_BY_WEEKDAY[weekday]     → todo un día
 *   3. DEFAULT_CAPACITY                 → fallback global
 *
 * Config real de Force (confirmada por Mel, 2026-06-10): TODAS las clases tienen
 * 5 lugares, EXCEPTO Mat Pilates (jueves) que caben 10 en todos sus horarios.
 * Si cambia, tocar solo este bloque — la agenda lo lee de aquí.
 *
 * weekday = índice de Date.getDay() (0=Domingo … 6=Sábado).
 */
export const DEFAULT_CAPACITY = 5;

/** Override por día completo. Jueves (4) = Mat Pilates → 10 lugares. */
export const CAPACITY_BY_WEEKDAY: Readonly<Record<number, number>> = {
  4: 10, // Jueves — Mat Pilates (10 lugares)
};

/** Override por slot puntual. Ej: { 1: { "07:15": 8 } }. */
export const CAPACITY_BY_SLOT: Readonly<
  Record<number, Readonly<Record<string, number>>>
> = {
  // 5: { "16:00": 12 }, // Viernes 4pm con 12
};

/** Capacidad (lugares) de un slot concreto (YYYY-MM-DD + "HH:mm"). */
export function getCapacity(isoDate: string, hora: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return DEFAULT_CAPACITY;
  const [, y, m, d] = match;
  const wd = new Date(Number(y), Number(m) - 1, Number(d)).getDay();
  const slot = CAPACITY_BY_SLOT[wd]?.[hora];
  if (typeof slot === "number") return slot;
  const day = CAPACITY_BY_WEEKDAY[wd];
  if (typeof day === "number") return day;
  return DEFAULT_CAPACITY;
}

// ─────────────────────────────────────────────────────────────────────────────
// ORIGEN (de dónde viene una reserva / un cliente) — etiqueta normalizada
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Normaliza el "Origen de reserva" de FitTune a la etiqueta que mostramos:
 *   Wellhub | TotalPass | FitTune.
 * Las reservas hechas por la webapp/app de FitTune o por el estudio (Admin) se
 * muestran como "FitTune". Devuelve null si no hay origen reconocible.
 */
export function originLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const n = raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
  if (!n || n === "-" || n === "n/a") return null;
  if (n.includes("wellhub") || n.includes("gympass")) return "Wellhub";
  if (n.includes("totalpass") || n.includes("total pass") || n.includes("totalp"))
    return "TotalPass";
  // webapp/app, web, app, admin, fitune, kiosk → la marca del estudio.
  return "FitTune";
}
