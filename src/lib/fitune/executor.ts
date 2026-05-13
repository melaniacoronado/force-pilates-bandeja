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

import type { Package, PaymentMethod, ClassType } from "@/lib/catalog";
import { getAuthenticatedContext, FituneSessionExpiredError } from "./browser";
import { ensureFituneSession } from "./auth";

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
  let browser: Awaited<ReturnType<typeof getAuthenticatedContext>>["browser"] | null = null;
  try {
    const ctx = await getAuthenticatedContext();
    browser = ctx.browser;
    const page = await ctx.context.newPage();
    await ensureFituneSession(page);

    console.log("[fitune:crearCliente] Navegando al formulario...");
    await page.goto(`${BASE}/app/clients/single_invite`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    console.log("[fitune:crearCliente] URL post-goto:", page.url());
    console.log("[fitune:crearCliente] title:", await page.title());

    // Dejar que React/Vue hidrate
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(800);

    // DIAGNÓSTICO: dump de inputs y botones visibles antes de tocar nada.
    // Cuando el selector falle, esto nos dice qué hay en pantalla realmente.
    const diag = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll("input, textarea, select")).map(
        (el) => ({
          tag: el.tagName.toLowerCase(),
          type: (el as HTMLInputElement).type ?? null,
          id: el.id || null,
          name: (el as HTMLInputElement).name || null,
          placeholder: (el as HTMLInputElement).placeholder || null,
          ariaLabel: el.getAttribute("aria-label"),
          visible: (el as HTMLElement).offsetParent !== null,
        })
      );
      const buttons = Array.from(document.querySelectorAll("button, [role=button]"))
        .map((el) => (el as HTMLElement).innerText?.trim().slice(0, 60))
        .filter(Boolean);
      const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
        .map((el) => (el as HTMLElement).innerText?.trim().slice(0, 100))
        .filter(Boolean);
      return { inputs, buttons, headings };
    });
    console.log("[fitune:crearCliente:diag] headings:", JSON.stringify(diag.headings));
    console.log("[fitune:crearCliente:diag] inputs:", JSON.stringify(diag.inputs, null, 2));
    console.log("[fitune:crearCliente:diag] buttons:", JSON.stringify(diag.buttons));

    // Esperar a que el form esté listo antes de fill — intentamos varias estrategias
    // por si placeholders/ids cambiaron desde el mapeo original.
    const nombreLocator = page
      .locator(
        [
          'input[placeholder="Ingresa un nombre"]',
          'input[placeholder*="nombre" i]',
          'input[name*="name" i][type="text"]',
          'input[id*="name" i][type="text"]',
        ].join(", ")
      )
      .first();
    await nombreLocator.waitFor({ state: "visible", timeout: 20_000 });

    await nombreLocator.fill(payload.nombre);
    await page
      .locator(
        [
          'input[placeholder="Ingresa un apellido"]',
          'input[placeholder*="apellido" i]',
          'input[name*="surname" i]',
          'input[name*="lastname" i]',
          'input[name*="last_name" i]',
        ].join(", ")
      )
      .first()
      .fill(payload.apellido);
    await page
      .locator(
        [
          'input[placeholder="Ingresa una dirección de correo"]',
          'input[placeholder*="correo" i]',
          'input[type="email"]',
          'input[name*="email" i]',
          'input[id*="email" i]',
        ].join(", ")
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
  metodo_pago: PaymentMethod;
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

const METODO_LABEL: Record<PaymentMethod, string> = {
  Efectivo: "Efectivo",
  Transferencia: "Transferencia bancaria",
};

export async function asignarMembresia(
  payload: AsignarMembresiaPayload
): Promise<FituneResult> {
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

    // Click en tab "Membresías"
    await page.getByRole("tab", { name: "Membresías" }).click();
    await page.waitForTimeout(500);

    // Click en "+ Nuevo"
    await page.getByRole("button", { name: "+ Nuevo" }).click();
    await page.waitForTimeout(800); // animación del panel

    // Seleccionar la membresía correcta
    const labelPaquete = PAQUETE_LABEL[payload.paquete];
    console.log("[fitune:asignarMembresia] Seleccionando paquete:", labelPaquete);
    await page.getByText(labelPaquete, { exact: false }).first().click();
    await page.waitForTimeout(500);

    // Continuar con el pago
    await page.getByRole("button", { name: "Continuar con el pago" }).click();
    await page.waitForTimeout(800);

    // Seleccionar método de pago (click en el tab correspondiente)
    const labelMetodo = METODO_LABEL[payload.metodo_pago];
    console.log("[fitune:asignarMembresia] Método de pago:", labelMetodo);
    await page.getByRole("tab", { name: labelMetodo }).click();
    await page.waitForTimeout(300);

    // Pagar ahora (1 click confirma)
    await page.getByRole("button", { name: "Pagar ahora" }).click();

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

    // Buscar la clase por nombre + hora
    const labelClase = CLASE_LABEL[payload.clase];
    const hora12 = to12h(payload.hora);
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
