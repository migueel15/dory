# ADR-063: Dictado persistente

- Status: parcialmente sustituido por ADR-072
- Date: 2026-12-22
- Supersedes: ADR-049 (en parte)

## Contexto

Un dictado vivía en el cuadro de texto donde empezaba. Enviar y salir, cambiar de hilo, volver atrás o apagar la pantalla lo cancelaban y el audio se perdía. En el móvil, además, la app lo cortaba al pasar a segundo plano y a los 5 minutos (ADR-049).

## Decisión

- El dictado no pertenece al cuadro sino al dispositivo que graba. El audio se guarda en ese dispositivo mientras se habla: en la app de Android, en su almacenamiento privado sin copia de seguridad; en el navegador, en IndexedDB. Dura como máximo 30 minutos.
- En Android graba un servicio en primer plano con micrófono, que sigue con otra app o con la pantalla apagada. Su notificación muestra el hilo y el tiempo y permite pausar, terminar y enviar. En Android 16 pide mostrarse como Live Update. No usa el formato propio de la isla de Xiaomi, que no es público.
- Cada dictado recuerda su destino. Si el cuadro está en pantalla recibe el texto; si no, el texto pasa al borrador guardado del hilo o del inicio.
- Al enviar, quien graba recibe también la petición preparada y la hace él mismo, así que salir de la página no la detiene. La petición lleva el identificador del dictado como `message_id`, o como `thread_id` si crea un hilo, y el nodo ignora las repeticiones.
- Un fallo de red o del modelo conserva el audio. Se reintenta al recuperar la conexión o a mano. Lo que quedó a medias al cerrarse la app o la página continúa al volver a abrir Dory.
- El historial, con su audio, se borra a las 24 horas y no sale del dispositivo.

## Consecuencias

- Android solo deja empezar a usar el micrófono con la app en pantalla; una vez empezado puede seguir en segundo plano.
- Google avisa de que ML Kit GenAI puede no funcionar en segundo plano. En ese caso el audio espera a que Dory vuelva a la pantalla. Cohere Nano transcribe también en segundo plano.
- El navegador no graba con la página cerrada: conserva lo grabado hasta ese momento.
- No se envía solo un dictado que responde a una pregunta, ni el primer mensaje de un hilo con archivos, plan o artefacto, porque necesitan la página. Su texto o su audio se conservan igualmente.
- Borrar los datos de la app o del navegador borra también el historial.
