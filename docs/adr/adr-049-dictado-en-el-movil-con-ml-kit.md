# ADR-049: Dictado de los hilos en el móvil con ML Kit

- Status: parcialmente sustituido por ADR-063 y ADR-072
- Date: 2026-12-03
- Supersedes: ADR-011 (en parte)

## Contexto

En la app de Android, el compositor de los hilos y los campos de texto enviaban el audio al nodo, que transcribe con sus modelos (ADR-011). Sin conexión al nodo no había dictado, y el audio salía del móvil. ML Kit GenAI Speech Recognition reconoce la voz en el propio teléfono, y T3 Code lo usa así en su app; en un Xiaomi 14T Pro funciona en modo avión.

## Decisión

- Si la app de Android admite ML Kit en el idioma del sistema, el dictado del compositor y de los campos de texto se hace en el móvil y el nodo no recibe el audio. Si no lo admite, se sigue usando el modelo del nodo (ADR-011).
- El código nativo (`device-dictation.kt`) graba con `AudioRecord` a 16 kHz en mono y entrega el PCM en directo a ML Kit por un pipe. Prueba primero el modo avanzado y después el básico. Si el modelo no está en el móvil, lo descarga la primera vez.
- La página del nodo lo usa a través de `DoryAndroid` (`dictationCheck`, `dictationStart`, `dictationStop`, `dictationCancel`) y recibe los eventos en `window.__doryDictation`: disponibilidad, grabación, nivel, texto parcial, texto final y error. El puente solo responde a la página de un nodo emparejado cuyo certificado coincide con la clave fijada.
- Una sesión dura como máximo 5 minutos y se cancela cuando la app pasa a segundo plano. El texto parcial se muestra mientras hablas, como con Nemotron.

## Consecuencias

- Requiere Android 12 o superior y los servicios de voz de Google. La librería está en alpha y el idioma es el del sistema.
- La primera vez hace falta red para descargar el modelo. Android puede limitar el uso por batería.
- La app incluye Kotlin y las corrutinas, porque la API de ML Kit solo existe para Kotlin.
- La captura de ideas sigue con el reconocedor de Android o Moonshine (ADR-023), y el navegador del escritorio sigue usando el nodo.
