# Resiliencia

Qué pasa cuando falla cada pieza, qué quedó pendiente y por qué. Los pendientes
del ejecutor solo aplican con una cuenta de FitTune activa; hoy la app corre en
modo demo.

## Cubierto

| Falla | Qué hace la app |
|---|---|
| Gemini responde con error transitorio | 3 intentos con espera de 1, 2 y 4 s (`src/lib/parser.ts`) |
| Gemini falla del todo | Guarda el mensaje con `status='error'` para no perderlo |
| Meta reenvía el mismo mensaje | Se ignora por `whatsapp_message_id` |
| Expira la sesión de FitTune | Avisa a los admin por push, máximo una vez cada 30 min |
| FitTune falla al confirmar | La acción queda en `fitune_pending` y se puede reintentar |
| Una suscripción push ya no existe | Se elimina al recibir 404 o 410 |

## Pendiente

**1. Reintentos en el ejecutor.** Un timeout del browser remoto obliga a
reintentar a mano. Conviene reintentar solo la conexión y la navegación, nunca el
envío del formulario: sin el punto 2, podría duplicar datos. Un bloqueo de
Cloudflare no se reintenta.

**2. Idempotencia en FitTune.** Si la respuesta se pierde después de enviar, no
hay forma de saber si la acción se registró. La solución es buscar antes de crear:
clientes por correo, reservas por cliente, fecha y hora. Hace más lenta cada
confirmación, así que vale la pena primero en clientes, donde duplicar cuesta más.

**3. Reintentos en Supabase.** Solo para errores de red, nunca para violaciones de
constraint o de permisos.

**4. Paquetes y clases fuera de catálogo.** El parser guarda el texto original en
`paquete_raw` y `clase_raw`, pero la tarjeta no lo resalta.

## Descartado

- **Circuit breaker:** demasiado para el volumen de un solo estudio.
- **Reintentar push con error 5xx:** la acción se ve de todos modos en la bandeja.
- **Tracing distribuido:** los logs de Vercel alcanzan a esta escala.
