-- ============================================================================
-- VOICE NOTES — soporte para notas de voz de WhatsApp.
-- ============================================================================
--
-- Cuando el webhook recibe un mensaje de audio, lo descargamos de la Media API
-- de Meta, lo mandamos a Gemini multimodal (transcripción + parseo en una sola
-- llamada) y guardamos la transcripción en `raw_message`. La columna nueva
-- `is_voice_note` permite a la UI distinguir el origen y mostrar un indicador
-- "🎤 Nota de voz" arriba del card, para que Fátima sepa de dónde vino el texto
-- si el parser falla.
-- ============================================================================

ALTER TABLE pending_actions
  ADD COLUMN IF NOT EXISTS is_voice_note boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN pending_actions.is_voice_note IS
  'true cuando el mensaje original era una nota de voz de WhatsApp. raw_message contiene la transcripción.';
