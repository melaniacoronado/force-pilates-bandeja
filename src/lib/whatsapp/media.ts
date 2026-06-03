/**
 * Helpers para descargar media de la WhatsApp Cloud API.
 *
 * Flujo de Meta para audio/voice notes (2 pasos):
 *   1. GET /v18.0/{media_id} con Authorization: Bearer {WHATSAPP_ACCESS_TOKEN}
 *      → devuelve { url, mime_type, file_size, sha256, id }
 *   2. GET esa URL con el mismo Bearer → devuelve los bytes.
 *
 * La URL del paso 1 caduca rápido (~5 min) y solo abre con el access token —
 * no se puede compartir.
 */

const GRAPH_API_VERSION = "v18.0";
const GRAPH_API_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string;
  sizeBytes: number;
}

/**
 * Cap defensivo. Gemini 2.5 Flash acepta hasta ~9.5 horas de audio, pero un
 * VN típico de Force es de 5-30 segundos. Si llega algo > 5 MB es señal de
 * que alguien mandó un archivo de audio largo en vez de un VN — abortamos
 * antes de gastar tokens.
 */
const MAX_AUDIO_BYTES = 5 * 1024 * 1024; // 5 MB

export async function downloadWhatsAppMedia(
  mediaId: string
): Promise<DownloadedMedia> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!token) {
    throw new Error("WHATSAPP_ACCESS_TOKEN no configurado");
  }

  // Paso 1: metadatos + URL temporal autenticada.
  const metaRes = await fetch(`${GRAPH_API_BASE}/${mediaId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!metaRes.ok) {
    const body = await metaRes.text().catch(() => "");
    throw new Error(
      `Meta media metadata ${metaRes.status}: ${body.slice(0, 200)}`
    );
  }

  const meta = (await metaRes.json()) as {
    url?: string;
    mime_type?: string;
    file_size?: number;
  };

  if (!meta.url || !meta.mime_type) {
    throw new Error("Meta media metadata sin url/mime_type");
  }

  if (typeof meta.file_size === "number" && meta.file_size > MAX_AUDIO_BYTES) {
    throw new Error(
      `Audio muy grande (${meta.file_size} bytes > ${MAX_AUDIO_BYTES})`
    );
  }

  // Paso 2: descarga binaria. Requiere el mismo Bearer — la URL no es pública.
  const fileRes = await fetch(meta.url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!fileRes.ok) {
    throw new Error(`Meta media download ${fileRes.status}`);
  }

  const arrayBuf = await fileRes.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);

  if (buffer.byteLength > MAX_AUDIO_BYTES) {
    throw new Error(
      `Audio muy grande (${buffer.byteLength} bytes > ${MAX_AUDIO_BYTES})`
    );
  }

  return {
    buffer,
    mimeType: meta.mime_type,
    sizeBytes: buffer.byteLength,
  };
}
