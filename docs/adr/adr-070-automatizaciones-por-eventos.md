# ADR-070: Automatizaciones y suscripciones de hilos por eventos

- Status: proposed, parcialmente sustituido por [ADR-078](adr-078-confirmacion-de-ci.md)
- Date: 2026-12-25
- Extends: ADR-036, ADR-039, ADR-069

## Contexto

Un hilo que sigue la CI de una PR mantiene un proceso esperando. El usuario quiere terminar el turno y que Dory reanude el hilo cuando llegue el resultado, y definir otros flujos propios.

## Decisión

### Eventos

`internal/signals` normaliza GitHub, webhooks genéricos y horarios. El identificador de un evento sale del suceso (ejecución e intento, revisión, comentario, commit), no de la entrega, así que el relay y el sondeo producen el mismo y se procesa una vez.

`ci.finished` se calcula siempre con la API de GitHub sobre el commit vigente. El webhook solo indica cuándo mirar. Un resultado de un commit anterior no lo produce. Al crear una suscripción se consulta el estado actual, lo que cubre una CI que terminó entre el push y la suscripción. Un éxito espera a que el conjunto de comprobaciones sea estable, porque GitHub las registra poco a poco: debe pasar un minuto desde la última. Un fallo no espera.

Sin relay, o si cae, el sondeo cubre los eventos que ofrece la API. Con relay sano, el sondeo reconcilia cada pocos minutos, al iniciar, al reconectar y al refrescar. Los sucesos transitorios que la API no conserva solo llegan por webhook.

El permiso para crear el webhook en GitHub es el de la sesión de GitHub de Dory, distinto de la autorización de Cloudflare. Si no alcanza, Dory muestra la URL y el secreto para crearlo a mano. Hay un webhook por repositorio, compartido por todas las reglas.

### Reglas

Una automatización se replica en la malla y combina un disparador, acciones y límites. Una suscripción es una automatización ligada a un hilo. Dory no crea ninguna por su cuenta.

Un único nodo evalúa cada regla: el dueño del hilo en una suscripción, o el que elija el usuario. Es la garantía contra la ejecución doble. A cambio, con ese nodo apagado la regla espera, y el relay conserva los eventos hasta su caducidad.

El nodo guarda el evento y crea la ejecución en una transacción, con clave única de regla y evento. El mensaje y el hilo nuevo usan identificadores derivados de la ejecución, de modo que repetir tras un reinicio no duplica. Antes de actuar se vuelve a leer la regla: pausarla o eliminarla cancela lo que esté en espera.

Para crear un hilo se prueba la lista de nodos por orden y se usa el primero conectado. Si la respuesta es ambigua, se reintenta en ese mismo nodo. Sin destino, la ejecución espera hasta su límite. Un hilo ocupado encola el mensaje. Archivar el hilo finaliza sus suscripciones.

### Seguridad

Las instrucciones, el destino, el modelo y los permisos salen de la regla. Los datos del evento se añaden al mensaje acotados y marcados como contenido externo no confiable. Un hilo reanudado conserva su modo de permisos. Un agente no puede crear una regla cuyo hilo nuevo tenga más permisos que el suyo. Las reglas creadas por un agente aparecen en la interfaz igual que las demás y se pueden revocar.

## Consecuencias

- Las reglas funcionan sin relay, con más retraso.
- Los webhooks genéricos necesitan relay.
- La regla depende de su nodo evaluador, por lo que conviene elegir uno que esté siempre encendido.
