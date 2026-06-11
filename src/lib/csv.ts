/**
 * csv.ts
 * Parser CSV mínimo y robusto, sin dependencias (el sandbox de Cowork no puede
 * correr `npm install` y no quería sumar papaparse solo para esto).
 *
 * Soporta:
 *  - Campos entre comillas dobles con comas y saltos de línea adentro.
 *  - Comillas escapadas "" dentro de campos citados.
 *  - CRLF y LF.
 *  - BOM al inicio del archivo (Excel lo agrega).
 *
 * Devuelve filas como objetos { header → valor } usando la primera fila como
 * headers (trimmeados).
 */

/** Parsea texto CSV a una matriz de strings (filas × columnas). */
export function parseCsvRows(input: string): string[][] {
  // Quitar BOM si existe.
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;

  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'; // comilla escapada
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      // ignorar; el \n que sigue cierra la fila
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      field = "";
      row = [];
    } else {
      field += ch;
    }
  }

  // Último campo / fila si el archivo no termina en newline.
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Filtrar filas completamente vacías (líneas en blanco al final, etc.).
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * Parsea CSV a objetos usando la primera fila como headers.
 * Headers se trimmean; valores se devuelven tal cual (sin trim) para no perder
 * espacios significativos — el caller decide.
 */
/**
 * Devuelve solo los headers (primera fila, trimmeados) del CSV. Útil cuando el
 * reporte trae 0 filas de datos: `parseCsvObjects` devuelve [] y no se podrían
 * derivar los headers de los objetos, pero el encabezado SÍ existe. Permite
 * distinguir "CSV con 0 filas" (válido, no-op) de "CSV vacío/corrupto" (error).
 */
export function parseCsvHeaders(input: string): string[] {
  const rows = parseCsvRows(input);
  return rows.length ? rows[0].map((h) => h.trim()) : [];
}

export function parseCsvObjects(input: string): Record<string, string>[] {
  const rows = parseCsvRows(input);
  if (rows.length === 0) return [];

  const headers = rows[0].map((h) => h.trim());
  const out: Record<string, string>[] = [];

  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i];
    const obj: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = cells[j] ?? "";
    }
    out.push(obj);
  }

  return out;
}
