# ADR-072: Destino del dictado por emparejamiento en Android

- Status: accepted
- Date: 2026-12-29
- Supersedes: ADR-049 y ADR-063 (en parte)

## Contexto

Un teléfono puede abrir varios nodos con distinta capacidad de cómputo. El usuario quiere aprovechar sus modelos sin perder la grabación al bloquear la pantalla o cambiar de aplicación.

## Decisión

El lanzador guarda «Móvil» o «Nodo» por emparejamiento. Al empezar, el servicio de Android fija ese destino para la grabación y conserva el control del micrófono, la notificación, el audio privado y el envío. «Nodo» permite transmitir el audio para transcribirlo con el modelo del entorno abierto. El historial sigue en el teléfono.

El teléfono guarda una única elección para el dictado local de los hilos y campos de texto, independiente del modelo del asistente. Se usa tanto en «Móvil» como al recuperar una transcripción fallida del nodo. Ambos selectores comparten los archivos de Cohere Nano. Al actualizar, el dictado conserva Cohere Nano si estaba activo y usa ML Kit en los demás casos.

En modo «Nodo», Android envía la grabación al terminar. La ruta de transcripción del nodo también acepta WAV para Nemotron y entrega el audio al motor por WebSocket local. Así Android puede dejar suspendida la interfaz sin incorporar otra biblioteca de red. El escritorio y el navegador conservan el dictado en directo.

Si falla el reconocimiento del nodo, Android procesa el audio original con el modelo del móvil solo para ese dictado. Un fallo al entregar el mensaje conserva el texto para reintentar el envío.

## Consecuencias

La pantalla del nodo puede quedar suspendida durante el dictado. El nodo usa su propia configuración de aceleración y puede tener un servicio de transcripción externo. El teléfono conserva el audio hasta 24 horas y ML Kit puede requerir volver a la aplicación. La captura de ideas desde el asistente mantiene su propio destino.
