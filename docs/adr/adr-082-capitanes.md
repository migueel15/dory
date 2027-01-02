# ADR-082: Capitanes (hilos orquestadores de tripulación)

- Status: proposed
- Date: 2027-01-02
- Extends: ADR-032, ADR-039, ADR-060

## Contexto

Cuando un objetivo requiere varios hilos en paralelo o abarca varios proyectos y nodos, el usuario tenía que saltar de hilo en hilo para revisar estados, responder preguntas o coordinar avances. Los subagentes actuales están pensados para delegaciones puntuales ligadas a un hilo de código o chat y muestran todo su ruido interno en la conversación.

## Decisión

Un **Capitán** es un hilo normal promovido al rol de coordinador mediante campos replicados en `threads` (`captain_promoted_at`, `captain_status` y `captain_id`, migración `00059_captains.sql`), más estado local en `thread_runtime` (`captain_brief_at`, `captain_pending_notices`).

1. **Relación de tripulación (`captain_id`)**: los hilos gestionados por un capitán (tanto subagentes lanzados por él como hilos independientes asignados) referencian al capitán en `captain_id` sin sobreescribir `parent_id`, por lo que liberar un hilo lo devuelve íntegro a la barra lateral y un miembro asignado puede seguir lanzando sus propios subagentes.
2. **Aislamiento de rol**: cualquier capitán se ejecuta con `harness.ToolPolicy{NoShell: true, NoEdit: true, NoWeb: true, MCPOnly: true}` en todos los arneses y recibe un catálogo MCP específico (`ModeCaptain`) que expone herramientas de coordinación (con carga inmediata para las herramientas de capitán) y 6 herramientas exclusivas (`captain_message_user`, `captain_status_update`, `captain_thread`, `captain_answer_request`, `captain_instructions_read`, `captain_instructions_update`), excluyendo terminal, servicios, navegador y dispositivos.
3. **Canal limpio y reactor de respuesta**: las respuestas explícitas del capitán se guardan con `code = "captain.message"` (con comprobación de mensajes nuevos del usuario no leídos) y la interfaz oculta por defecto el trabajo interno con un alternador opcional. Si un capitán termina un turno iniciado por el usuario sin llamar a `captain_message_user`, el runtime inyecta un único recordatorio (`captain.unanswered_nudge`).
4. **Entrega de resultados y peticiones**: `notifyParent` entrega `Outcome` al capitán tanto por `parent_id` como por `captain_id`, reabriendo capitanes asentados (`settled_at`). El endpoint `GET /api/threads/{id}/captain` agrega tripulación y peticiones pendientes (preguntas y secretos) para responderlas directamente desde el chat del capitán o gestionarlas desde la pestaña «Tripulación» del panel lateral.
5. **Instrucciones del capitán y del equipo**: los hilos guardan `captain_instructions` (reglas exclusivas del capitán) y `captain_crew_instructions` (reglas del equipo, migración `00060_captain_instructions.sql`). Las instrucciones del equipo se heredan de forma recursiva por `CaptainID`/`ParentID` en todos los hilos de la tripulación y sus subagentes, y se actualizan en caliente por delta en la siguiente llamada sin reiniciar las sesiones activas.

## Consecuencias

- La barra lateral oculta los hilos con `captain_id` y agrega su estado (`waiting`, `error`, `working`) y contadores al capitán, manteniendo una sola vista por esfuerzo coordinado en escritorio y móvil.
- Al degradar un capitán, sus hilos asignados (`captain_id`) se liberan automáticamente para evitar hilos huérfanos; al archivar o eliminar un capitán, su tripulación forma parte del grupo de archivado/borrado.
- Cambiar el rol de un hilo reinicia su sesión de arnés conservando el historial portable para que el cambio de catálogo MCP e instrucciones surta efecto en el siguiente turno.
