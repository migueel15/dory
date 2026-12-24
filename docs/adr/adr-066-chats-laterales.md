# ADR-066: Chats laterales

- Estado: proposed

## Contexto

El usuario quiere consultar otra idea mientras un hilo sigue trabajando, sin interrumpirlo ni convertirla en una delegación (`parent_id`) o en un hilo creado por el agente (`origin_id`).

## Decisión

- Un chat lateral es un hilo normal con la columna replicada `threads.side_of`. Usa el runtime, la cola, la sesión y los eventos de cualquier hilo (ADR-036 a 040) y vive en el nodo del principal.
- Comparte la carpeta y la rama del principal. No crea worktrees, no hace pull y no puede volver a un mensaje anterior, porque restaurar archivos afectaría al principal.
- El contexto del principal se fija al crearlo en `thread_runtime.side_context`, con la selección de texto del ADR-010, y abre cada sesión nueva hasta un `/clear`.
- Sus permisos nunca superan los que tiene el principal en cada turno.
- No pertenece a la tarea del principal ni aparece en listas, grupos o delegaciones.
- El principal y sus laterales solo se hablan con `thread_send`, cuando el usuario lo pide.
- Archivar, restaurar y eliminar el principal arrastra a sus laterales. Un hilo con laterales activos no se puede migrar.

## Consecuencias

- Mientras un lateral sin archivar use un worktree, la limpieza tras la fusión no lo retira.
- Los nodos sin esta versión no reconocen `side_of` y muestran los laterales como hilos normales.
