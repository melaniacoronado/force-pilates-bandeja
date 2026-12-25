/**
 * executor.ts
 * Ejecuta acciones en FitTune usando Playwright.
 *
 * Basado en fitune-map.md — sesión de mapeo 2026-05-11 con Fátima.
 *
 * Tres flujos:
 *   1. crearCliente       → /app/clients/single_invite
 *   2. asignarMembresia   → /app/clients/{id}/edit → tab Membresías
 *   3. registrarReserva   → /app/calendar → clase → Añadir contacto
 */

import type { Package, ClassType, UiPaymentMethod } from "@/lib/catalog";
import { snapHourToSchedule } from "@/lib/catalog";
import { getAuthenticatedContext, FituneSessionExpiredError } from "./browser";
import { ensureFituneSession } from "./auth";
import { IS_DEMO, simulateFituneStep } from "@/lib/demo";

// El admin de FitTune vive bajo /admin/app/... (no solo /app/...). Las URLs
// reales son: /admin/app/clients, /admin/app/calendar, etc. El mapeo original
// que armamos con Fátima estaba sin el prefijo /admin — confirmado el
// 2026-05-13 por la URL post-login: https://admin.fitune.io/admin/app/home
const BASE = "https://admin.fitune.io/admin";

// ─── Resultado estándar ────────────────────────────────────────────────────

export interface FituneResult {
  ok: boolean;
  error?: string;
  detail?: string; // info extra para debugging
}

// ─── 1. CREAR CLIENTE ─────────────────────────────────────────────────────

export interface CrearClientePayload {
  nombre: string;
  apellido: string;
  email: string;
  telefono?: string; // opcional, ej: "8112345678"
}

export async function crearCliente(
  payload: CrearClientePayload
): Promise<FituneResult> {
  if (IS_DEMO) return simulateFituneStep("crearCliente");

  let browser: Awaited<ReturnType<typeof getAuthenticatedContext>>["browser"] | null = null;
  try {
    const ctx = await getAuthenticatedContext();
    browser = ctx.browser;
    const page = await ctx.context.newPage();
    await ensureFituneSession(page);

    // FitTune NO tiene una URL directa al form de un solo contacto.
    // `/clients/single_invite` redirige a `/clients/invite` que es un CHOOSER
    // con dos cards: "Añadir un nuevo contacto" vs "Añade varios contactos
    // a la vez". Hay que clickear el primero para llegar al form real.
    // Descubrimiento: 2026-05-13 vía session viewer de Browserbase.
    console.log("[fitune:crearCliente] Navegando al chooser de contactos...");
    await page.goto(`${BASE}/app/clients/invite`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    console.log("[fitune:crearCliente] URL post-goto:", page.url());
    console.log("[fitune:crearCliente] title:", await page.title());

    // Click en la card "Añadir un nuevo contacto" para abrir el form de single.
    // Esperamos primero que el heading esté visible (la página puede tardar en hidratarse).
    console.log("[fitune:crearCliente] Esperando card 'Añadir un nuevo contacto'...");
    const singleContactCard = page
      .getByText("Añadir un nuevo contacto", { exact: false })
      .first();
    await singleContactCard.waitFor({ state: "visible", timeout: 30_000 });
    await singleContactCard.click({ timeout: 10_000 });
    console.log("[fitune:crearCliente] Click en card hecho. URL:", page.url());

    // Esperar a que Vue/React hidrate y monte el form. En Browserbase puede
    // ser lento, por eso 60s. Usamos el id real `#inputName` que Mel confirmó
    // inspeccionando en su Chrome el 2026-05-13.
    let formAppeared = false;
    try {
      await page.waitForSelector('input#inputName', {
        state: "visible",
        timeout: 60_000,
      });
      formAppeared = true;
      console.log("[fitune:crearCliente] Form montado (#inputName visible)");
    } catch {
      console.warn("[fitune:crearCliente] #inputName NUNCA apareció en 60s. Corriendo diag exhaustivo...");
    }

    if (!formAppeared) {
      // DIAGNÓSTICO EXHAUSTIVO solo si la espera del input falló.
      const diag = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll("input, textarea, select")).map(
        (el) => ({
          tag: el.tagName.toLowerCase(),
          type: (el as HTMLInputElement).type ?? null,
          id: el.id || null,
          name: (el as HTMLInputElement).name || null,
          placeholder: (el as HTMLInputElement).placeholder || null,
          ariaLabel: el.getAttribute("aria-label"),
        })
      );
      const buttons = Array.from(document.querySelectorAll("button, [role=button]"))
        .map((el) => (el as HTMLElement).innerText?.trim().slice(0, 60))
        .filter(Boolean);
      const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
        .map((el) => (el as HTMLElement).innerText?.trim().slice(0, 100))
        .filter(Boolean);
      const links = Array.from(document.querySelectorAll("a"))
        .map((a) => ({
          text: (a as HTMLAnchorElement).innerText?.trim().slice(0, 80),
          href: (a as HTMLAnchorElement).getAttribute("href"),
        }))
        .filter((l) => l.text);
      const forms = Array.from(document.querySelectorAll("form")).map((f) => ({
        action: f.getAttribute("action"),
        id: f.id || null,
        childInputs: f.querySelectorAll("input, textarea, select").length,
      }));
      const iframes = Array.from(document.querySelectorAll("iframe")).map((f, i) => {
        let inputsInside = -1;
        try {
          const doc = (f as HTMLIFrameElement).contentDocument;
          if (doc) inputsInside = doc.querySelectorAll("input, textarea, select").length;
        } catch {
          // cross-origin → no podemos leer
        }
        return {
          index: i,
          src: (f as HTMLIFrameElement).getAttribute("src"),
          name: (f as HTMLIFrameElement).name || null,
          id: f.id || null,
          inputsInside,
        };
      });
      return {
        inputs,
        buttons,
        headings,
        links: links.slice(0, 20),
        forms,
        iframes,
        bodyLen: document.body?.innerHTML.length ?? 0,
      };
    });
      console.log("[fitune:crearCliente:diag] headings:", JSON.stringify(diag.headings));
      console.log("[fitune:crearCliente:diag] inputs:", JSON.stringify(diag.inputs));
      console.log("[fitune:crearCliente:diag] buttons:", JSON.stringify(diag.buttons));
      console.log("[fitune:crearCliente:diag] forms:", JSON.stringify(diag.forms));
      console.log("[fitune:crearCliente:diag] iframes:", JSON.stringify(diag.iframes));
      console.log("[fitune:crearCliente:diag] links:", JSON.stringify(diag.links));
      console.log("[fitune:crearCliente:diag] bodyLen:", diag.bodyLen);
      console.log("[fitune:crearCliente:diag] page.frames count:", page.frames().length);
      for (const frame of page.frames()) {
        console.log(
          `[fitune:crearCliente:diag] frame name=${frame.name() || "<none>"} url=${frame.url()}`
        );
      }
      throw new Error(
        "El form de FitTune no se renderizó dentro de Browserbase (#inputName no apareció en 60s). Revisar diag arriba."
      );
    }

    // Llenar campos por id (confirmados con Mel inspeccionando en su Chrome).
    // Caemos a placeholder como fallback por si algún id cambia.
    await page
      .locator('input#inputName, input[placeholder="Ingresa un nombre"]')
      .first()
      .fill(payload.nombre);
    await page
      .locator(
        'input#inputLastName, input#inputSurname, input[placeholder="Ingresa un apellido"]'
      )
      .first()
      .fill(payload.apellido);
    await page
      .locator(
        'input#inputEmail, input[type="email"], input[placeholder="Ingresa una dirección de correo"]'
      )
      .first()
      .fill(payload.email);

    // Teléfono (opcional — expande sección "Información adicional")
    if (payload.telefono) {
      const infoAdicional = page.getByText("Información adicional");
      await infoAdicional.click();
      await page.waitForTimeout(300); // animación del accordion
      // El campo de teléfono tiene el placeholder del número de ejemplo
      const telInput = page.locator('input[type="tel"], input[placeholder*="123"]');
      await telInput.fill(payload.telefono);
    }

    // Submit
    await page.getByRole("button", { name: "Añadir" }).click();

    // Esperar confirmación: redirige a la lista o al perfil del cliente nuevo
    await page.waitForURL("**/app/clients/**", { timeout: 15_000 });

    console.log("[fitune:crearCliente] Cliente creado exitosamente");
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[fitune:crearCliente] Error:", msg);
    if (err instanceof FituneSessionExpiredError) {
      return { ok: false, error: "Sesión FitTune expirada", detail: msg };
    }
    return { ok: false, error: "Error creando cliente en FitTune", detail: msg };
  } finally {
    if (browser) await browser.close();
  }
}

// ─── 2. ASIGNAR MEMBRESÍA ─────────────────────────────────────────────────

export interface AsignarMembresiaPayload {
  /** Nombre del cliente tal como aparece en FitTune (para buscarlo) */
  cliente_nombre_completo: string;
  paquete: Package;
  metodo_pago: UiPaymentMethod;
}

/** Mapeo entre Package (nuestro catálogo) y texto visible en FitTune */
const PAQUETE_LABEL: Record<Package, string> = {
  "Sesión Prueba": "CLASE DE PRUEBA",
  "1 Sesión": "1 SESION",
  "4 Sesiones": "4 SESIONES",
  "8 Sesiones": "8 SESIONES",
  "12 Sesiones": "12 SESIONES",
  "16 Sesiones": "16 SESIONES",
  Ilimitado: "ILIMITADO",
};

const METODO_LABEL: Record<UiPaymentMethod, string> = {
  Efectivo: "Efectivo",
  Transferencia: "Transferencia bancaria",
};

export async function asignarMembresia(
  payload: AsignarMembresiaPayload
): Promise<FituneResult> {
  if (IS_DEMO) return simulateFituneStep("asignarMembresia");

  let browser: Awaited<ReturnType<typeof getAuthenticatedContext>>["browser"] | null = null;
  try {
    const ctx = await getAuthenticatedContext();
    browser = ctx.browser;
    const page = await ctx.context.newPage();
    await ensureFituneSession(page);

    // Buscar al cliente en Contactos
    console.log("[fitune:asignarMembresia] Buscando cliente:", payload.cliente_nombre_completo);
    await page.goto(
      `${BASE}/app/clients?contactType=all&segment=&page=1`,
      { waitUntil: "domcontentloaded", timeout: 45_000 }
    );
    await page.waitForSelector('input[placeholder="Buscar un contacto"]', {
      timeout: 20_000,
    });

    const searchInput = page.locator('input[placeholder="Buscar un contacto"]');
    await searchInput.fill(payload.cliente_nombre_completo);
    await page.waitForTimeout(800); // debounce de la búsqueda

    // Hacer click en el primer resultado que coincida
    const primerResultado = page
      .locator("table tr, [data-testid='contact-row']")
      .filter({ hasText: payload.cliente_nombre_completo })
      .first();

    // Si no encontramos por data-testid, buscar el nombre en cualquier fila
    const fila = page.getByText(payload.cliente_nombre_completo).first();
    await fila.click();

    // Esperar a que cargue el perfil del cliente
    await page.waitForURL("**/app/clients/**/edit", { timeout: 10_000 });
    console.log("[fitune:asignarMembresia] Perfil del cliente cargado:", page.url());

    // Click en tab "Membresías" del PERFIL del cliente (no el del sidebar).
    // FitTune tiene "Membresías" en 2 lugares:
    //   1. Sidebar izquierdo → catálogo global de paquetes (/admin/app/memberships)
    //   2. Tab dentro del perfil del cliente → ciclos de membresía del cliente
    // El primer `getByText` cae en (1). Anclamos en el contenedor que tiene
    // los 4 tabs juntos (Reservas / Membresías / Facturas / Detalles) — ese
    // contenedor solo existe en el perfil.
    // FitTune NO usa role="tab", son <a>/<div> con estilos.
    // Descubrimiento: 2026-05-13 vía session viewer de Browserbase.
    console.log("[fitune:asignarMembresia] Click en tab Membresías (del perfil)...");
    const tabsContainer = page
      .locator("div, nav, ul")
      .filter({ has: page.getByText("Reservas", { exact: true }) })
      .filter({ has: page.getByText("Facturas", { exact: true }) })
      .filter({ has: page.getByText("Detalles", { exact: true }) })
      .last();
    const tabMembresias = tabsContainer.getByText("Membresías", { exact: true });
    await tabMembresias.waitFor({ state: "visible", timeout: 20_000 });
    await tabMembresias.click({ timeout: 10_000 });
    await page.waitForTimeout(800);
    console.log("[fitune:asignarMembresia] URL post-click tab:", page.url());

    // Confirmar que estamos en la sección Membresías esperando algo que
    // SOLO sale ahí (botón "+ Nuevo" o el header "Ciclos de membresías").
    console.log("[fitune:asignarMembresia] Esperando sección Membresías cargada...");
    await page
      .getByText("Ciclos de membresías", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });

    // Click en "+ Nuevo" — selector permisivo por si el role no es button.
    console.log("[fitune:asignarMembresia] Click en + Nuevo...");
    const btnNuevo = page
      .locator('button, a, [role="button"]')
      .filter({ hasText: /\+\s*Nuevo/ })
      .first();
    await btnNuevo.waitFor({ state: "visible", timeout: 15_000 });
    await btnNuevo.click({ timeout: 10_000 });
    await page.waitForTimeout(1_200); // animación del panel/modal

    // Seleccionar la membresía correcta.
    // Estructura observada en FitTune: cada paquete está envuelto en su propio
    // contenedor con HEADING ("1 SESION") y CARD con info ("Una-vez • $250 •
    // 1 crédito"). El click debe ser en el card, NO en el heading.
    //
    // BUG histórico (2026-05-14): la xpath previa
    //   `ancestor::*[1]/following::*[contains(., "crédito")][1]`
    // saltaba al SIGUIENTE contenedor (siguiente paquete) en lugar de quedarse
    // en el del paquete buscado. Resultado: pedir "1 Sesión" terminaba
    // clickeando "BDAY🎉" — el card inmediatamente posterior en DOM.
    //
    // Fix: usar filter chain de Playwright para encontrar el contenedor más
    // específico que tenga AMBOS el heading exacto Y el texto de precio.
    // `.last()` selecciona el match más profundo (el más específico) en DOM
    // order, evitando subir al wrapper de TODO el modal.
    const labelPaquete = PAQUETE_LABEL[payload.paquete];
    console.log("[fitune:asignarMembresia] Buscando card del paquete:", labelPaquete);

    // DIAG previo: capturar qué textos hay en pantalla AHORA mismo (antes de
    // intentar matchear). Si "1 SESION" no aparece en este snapshot, sabemos
    // que el modal aún no terminó de renderizar O que FitTune usa otro texto.
    //
    // NOTA (2026-05-15): intenté scope al modal con `getByText("Agregar al
    // carrito")` pero rompió: ese texto no aparece como esperaba en el DOM.
    // Volvimos a búsqueda global; la sanity check sigue protegiendo del bug
    // de BDAY porque verifica que el card seleccionado realmente contenga
    // el labelPaquete en su texto.
    const diagPreClick = await page.evaluate(() => {
      const headings = Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, strong, b"))
        .map((el) => (el as HTMLElement).innerText?.trim().slice(0, 120))
        .filter((t) => t && t.length > 0);
      const conCredito = Array.from(document.querySelectorAll("*"))
        .filter((el) => {
          const txt = (el as HTMLElement).innerText?.trim() ?? "";
          return txt.length > 0 && txt.length < 200 && /Una-vez|crédito/i.test(txt);
        })
        .slice(0, 15)
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          text: (el as HTMLElement).innerText?.trim().slice(0, 120),
        }));
      return {
        url: location.href,
        headings: headings.slice(0, 30),
        conCredito,
      };
    });
    console.log(
      "[fitune:asignarMembresia:diag] Headings visibles:",
      JSON.stringify(diagPreClick.headings)
    );
    console.log(
      "[fitune:asignarMembresia:diag] Elementos con Una-vez/crédito:",
      JSON.stringify(diagPreClick.conCredito)
    );

    // Confirmar que el heading exacto existe en algún lado de la página
    // (fail fast con mensaje claro si FitTune renombró el paquete).
    const headingPaquete = page.getByText(labelPaquete, { exact: true }).first();
    await headingPaquete.waitFor({ state: "visible", timeout: 15_000 });

    // Encontrar el contenedor del paquete: filtra por elementos que contienen
    // el heading exacto Y el texto "Una-vez" / "crédito" (info de precio).
    // Eso descarta secciones gigantes que contienen todos los paquetes y aísla
    // SOLO el contenedor del paquete que queremos.
    const candidatosCard = page
      .locator("div, section, article, a, button, li")
      .filter({ has: page.getByText(labelPaquete, { exact: true }) })
      .filter({ hasText: /Una-vez|crédito/ });

    const numCandidatos = await candidatosCard.count();
    console.log(
      `[fitune:asignarMembresia] Candidatos para "${labelPaquete}": ${numCandidatos}`
    );

    if (numCandidatos === 0) {
      throw new Error(
        `No se encontró ningún contenedor con heading "${labelPaquete}" + precio. ¿FitTune cambió el DOM?`
      );
    }

    // .last() = el match más profundo (más específico) en DOM order.
    // Para una jerarquía como <modal><list><card-paquete>...</card-paquete>...</list></modal>
    // los 3 ancestors matchean, pero <card-paquete> es el que queremos.
    const cardPaquete = candidatosCard.last();
    await cardPaquete.waitFor({ state: "visible", timeout: 15_000 });

    // DIAG: verificar exactamente qué elemento vamos a clickear — tag, clase,
    // y texto. Si el bug regresa, este log lo identifica al instante.
    const cardInfo = await cardPaquete.evaluate((el) => ({
      tag: el.tagName.toLowerCase(),
      className: typeof (el as HTMLElement).className === "string"
        ? (el as HTMLElement).className.slice(0, 120)
        : null,
      text: (el as HTMLElement).innerText?.trim().slice(0, 200) ?? null,
      rect: (() => {
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      })(),
    }));
    console.log(
      "[fitune:asignarMembresia] Clickeando card →",
      JSON.stringify(cardInfo)
    );

    // Sanity check: el texto del card debe incluir el labelPaquete. Si no,
    // estamos por clickear el paquete equivocado — abortar antes del click.
    if (!cardInfo.text?.includes(labelPaquete)) {
      throw new Error(
        `Card seleccionado NO contiene "${labelPaquete}" en su texto. Texto del card: "${cardInfo.text}". Abortando para no crear venta equivocada.`
      );
    }

    await cardPaquete.click({ timeout: 10_000 });
    await page.waitForTimeout(1_200);
    console.log("[fitune:asignarMembresia] Card del paquete clickeado. Diag panel derecho:");

    // Diag rápido: qué textos hay ahora en el panel "Nueva venta" / carrito.
    // Esto nos dice cómo se llaman los botones siguientes (cobrar, confirmar, etc.)
    const diagBotones = await page.evaluate(() => {
      return Array.from(document.querySelectorAll("button, a, [role='button']"))
        .map((el) => (el as HTMLElement).innerText?.trim().slice(0, 60))
        .filter(Boolean);
    });
    console.log(
      "[fitune:asignarMembresia:diag] botones visibles:",
      JSON.stringify(diagBotones)
    );

    // Intentar avanzar: probamos los nombres más probables del botón siguiente.
    // Si ninguno aparece, el diag de arriba nos dirá cuál es el real.
    const btnSiguiente = page
      .locator('button, a, [role="button"]')
      .filter({
        hasText:
          /Continuar con el pago|Continuar|Cobrar|Confirmar venta|Confirmar|Pagar/i,
      })
      .first();
    await btnSiguiente.waitFor({ state: "visible", timeout: 15_000 });
    const btnText = await btnSiguiente.innerText();
    console.log("[fitune:asignarMembresia] Click en botón siguiente:", btnText);
    await btnSiguiente.click({ timeout: 10_000 });
    await page.waitForTimeout(1_500);

    // Método de pago — selector permisivo (puede ser tab, radio, card, etc.)
    const labelMetodo = METODO_LABEL[payload.metodo_pago];
    console.log("[fitune:asignarMembresia] Método de pago:", labelMetodo);
    const metodoEl = page.getByText(labelMetodo, { exact: true }).first();
    await metodoEl.waitFor({ state: "visible", timeout: 15_000 });
    await metodoEl.click({ timeout: 10_000 });
    await page.waitForTimeout(500);

    // Confirmar pago — probamos varios nombres.
    console.log("[fitune:asignarMembresia] Click en botón de confirmar pago...");
    const btnPagar = page
      .locator('button, a, [role="button"]')
      .filter({
        hasText: /Pagar ahora|Confirmar pago|Confirmar venta|Cobrar|Finalizar/i,
      })
      .first();
    await btnPagar.waitFor({ state: "visible", timeout: 15_000 });
    const btnPagarText = await btnPagar.innerText();
    console.log("[fitune:asignarMembresia] Botón de pago:", btnPagarText);
    await btnPagar.click({ timeout: 10_000 });

    // Esperar a que el panel se cierre o aparezca confirmación
    await page.waitForTimeout(2_000);

    console.log("[fitune:asignarMembresia] Membresía asignada exitosamente");
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[fitune:asignarMembresia] Error:", msg);
    if (err instanceof FituneSessionExpiredError) {
      return { ok: false, error: "Sesión FitTune expirada", detail: msg };
    }
    return {
      ok: false,
      error: "Error asignando membresía en FitTune",
      detail: msg,
    };
  } finally {
    if (browser) await browser.close();
  }
}

// ─── 3. REGISTRAR RESERVA ─────────────────────────────────────────────────

export interface RegistrarReservaPayload {
  /** Nombre completo del cliente para buscar en "Añadir contacto" */
  cliente_nombre_completo: string;
  clase: ClassType;
  fecha: string; // ISO YYYY-MM-DD
  hora: string;  // HH:mm en formato 24h, ej: "07:15"
}

/** Mapeo de ClassType a texto visible en el calendario de FitTune */
const CLASE_LABEL: Record<ClassType, string> = {
  "Buns of Steel": "Buns",
  "Upper Body": "Upper Body",
  "Fire Up": "Fire",
  "Mat Pilates": "Mat Pilates",
  "Breathe & Stretch": "Breathe & Stretch",
  Shuffle: "Shuffle",
};

/** Convierte "07:15" → "7:15 AM" / "19:00" → "7:00 PM" para matchear en UI */
function to12h(hora24: string): string {
  const [hStr, mStr] = hora24.split(":");
  let h = parseInt(hStr, 10);
  const m = mStr ?? "00";
  const period = h >= 12 ? "PM" : "AM";
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${h}:${m} ${period}`;
}

export async function registrarReserva(
  payload: RegistrarReservaPayload
): Promise<FituneResult> {
  // ── Auto-snap de hora al horario real de Force ──
  // Fátima a veces escribe "10:00" en el card cuando el slot real es "10:15".
  // FitTune no tiene clase a las 10:00 y el executor falla con timeout buscando
  // un evento que no existe. Snappeamos acá en el último momento para que
  // valga tanto si vino del parser como si Fátima editó a mano.
  // Si la hora no aplica al día (matched=false), fallamos con error claro
  // antes de gastar una sesión de Browserbase.
  const snap = snapHourToSchedule(payload.fecha, payload.hora);
  if (!snap.matched) {
    return {
      ok: false,
      error: `La hora ${payload.hora} no aplica al ${payload.fecha} — revisa el horario`,
    };
  }
  const horaResolved = snap.resolved;
  if (snap.snapped) {
    console.log(
      `[fitune:registrarReserva] Hora ajustada: ${payload.hora} → ${horaResolved}`
    );
  }

  // Después del snap a propósito: en demo una hora inválida también se rechaza.
  if (IS_DEMO) return simulateFituneStep("registrarReserva");

  let browser: Awaited<ReturnType<typeof getAuthenticatedContext>>["browser"] | null = null;
  try {
    const ctx = await getAuthenticatedContext();
    browser = ctx.browser;
    const page = await ctx.context.newPage();
    await ensureFituneSession(page);

    // Navegar al calendario en la fecha correcta
    const calendarUrl = `${BASE}/app/calendar?date=${payload.fecha}&tab=1`;
    console.log("[fitune:registrarReserva] Navegando al calendario:", calendarUrl);
    await page.goto(calendarUrl, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    // Esperar a que el calendario esté renderizado
    await page
      .waitForSelector(".fc-event, [class*='event'], [class*='class']", {
        timeout: 20_000,
      })
      .catch(() => {
        console.log(
          "[fitune:registrarReserva] No se detectaron eventos en el calendario para esa fecha"
        );
      });

    // Buscar la clase por nombre + hora (ya snappeada al slot real)
    const labelClase = CLASE_LABEL[payload.clase];
    const hora12 = to12h(horaResolved);
    console.log(
      `[fitune:registrarReserva] Buscando clase "${labelClase}" a las ${hora12}`
    );

    // La clase aparece como un bloque con el nombre y la hora
    // Buscamos el contenedor que tenga ambos textos
    const bloqueClase = page
      .locator(".fc-event, [class*='event'], [class*='class']")
      .filter({ hasText: labelClase })
      .filter({ hasText: hora12 })
      .first();

    // Fallback: buscar por hora primero, luego filtrar por clase
    await bloqueClase
      .click()
      .catch(async () => {
        console.log("[fitune:registrarReserva] Fallback: buscando por texto combinado");
        await page
          .locator(`text=${hora12}`)
          .locator("xpath=ancestor::*[contains(@class,'event') or contains(@class,'fc')]")
          .filter({ hasText: labelClase })
          .first()
          .click();
      });

    // Esperar a que abra el panel de la clase
    await page.waitForTimeout(1_000);

    // Buscar al cliente en "Añadir contacto"
    console.log("[fitune:registrarReserva] Añadiendo contacto:", payload.cliente_nombre_completo);
    const buscarContacto = page.locator(
      'input[placeholder="Buscar un contacto"]'
    );
    await buscarContacto.fill(payload.cliente_nombre_completo);
    await page.waitForTimeout(800); // debounce

    // Seleccionar el cliente del dropdown
    await page
      .getByText(payload.cliente_nombre_completo, { exact: false })
      .first()
      .click();

    await page.waitForTimeout(500);

    // Confirmar reservación
    await page.getByRole("button", { name: "Confirmar reservación" }).click();
    await page.waitForTimeout(2_000);

    console.log("[fitune:registrarReserva] Reserva confirmada exitosamente");
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[fitune:registrarReserva] Error:", msg);
    if (err instanceof FituneSessionExpiredError) {
      return { ok: false, error: "Sesión FitTune expirada", detail: msg };
    }
    return {
      ok: false,
      error: "Error registrando reserva en FitTune",
      detail: msg,
    };
  } finally {
    if (browser) await browser.close();
  }
}
