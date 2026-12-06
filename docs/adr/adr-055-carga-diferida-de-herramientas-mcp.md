# ADR-055: Carga diferida de herramientas MCP

- Status: accepted
- Date: 2026-12-06

## Context

El catálogo MCP de un nodo supera el centenar de herramientas y casi todas viajan en cada turno dentro de la lista de herramientas del arnés. Con modelos y ventanas de contexto ajustadas, el coste fijo de esa lista reduce el espacio útil para el trabajo del hilo, aunque en un turno concreto solo se usen unas pocas herramientas.

MCP ofrece `tools/list_changed` para que el servidor amplíe el catálogo durante la sesión. Dory sirve un transporte HTTP stateless: `tools/list` se responde sin sesión, así que no hay una conexión donde emitir esa notificación, y el soporte de los arneses es desigual. La alternativa es que el agente pida lo que necesita: una búsqueda que devuelve esquemas y una llamada que ejecuta la herramienta elegida.

## Decision

- Se añade una exposición **diferida** del catálogo, activada por el ajuste de nodo `mcp_deferred_tools` (activo por defecto). Con él, Dory añade `?tools=deferred` a la URL del MCP de los hilos de Codex, OpenCode y Antigravity. Claude Code no la recibe: ya tiene búsqueda de herramientas propia (`DeferredTools`) y sigue viendo el catálogo completo, que su arnés deja detrás de `ToolSearch`.
- La exposición diferida registra **doce herramientas núcleo** (`get_task`, `ensure_thread_task`, `save_task`, `plan_read`, `plan_write`, `plan_edit`, `recall`, `remember`, `search`, `ask_user`, `request_secret`, `create_issue`), las que necesita casi todo turno, más dos herramientas de metaacceso:
  - `tool_search` busca por palabras o con `select:nombre1,nombre2` en un índice inmutable y sin dependencias (`internal/mcp/toolindex`) construido a partir de los mismos esquemas que `tools/list`. Su descripción es un índice ligero de grupos con su número de herramientas y su propósito, de modo que el modelo vea qué hay sin pagar el coste de cada esquema. Devuelve hasta 20 resultados con su esquema de entrada.
  - `tool_call` ejecuta `{name, arguments}` solo sobre herramientas visibles en el modo del hilo. Reutiliza el mismo cuerpo que la llamada directa, así que respeta los ámbitos de lectura y escritura, los recibos y la forma de los errores. Una herramienta inexistente u oculta responde `not_found`.
- Se descarta `tools/list_changed` como mecanismo principal: el transporte HTTP stateless no mantiene la sesión donde emitirlo y los arneses lo soportan de forma desigual. El proxy de búsqueda y llamada funciona igual en todos y no depende de la conexión.
- El **núcleo es fijo** y no se negocia por arnés: garantiza que el flujo básico de `dory-workflow` (tarea, plan, memoria, búsqueda y pregunta) funcione sin una llamada previa a `tool_search`, y mantiene pequeño el texto de instrucciones.
- Cada fuente del índice agrupa sus herramientas y declara su **ámbito por grupo** (`ScopeCode`, `ScopeChat` o `ScopeAll`). La exposición completa y la diferida filtran igual: un hilo `code` ve los grupos de código y un hilo `chat` los de chat; los grupos `terminal` y `services` quedan en `ScopeCode`. Este esquema de fuentes, grupos y ámbitos es el contrato que reutilizan los conectores externos y la separación de modos.

## Consequences

- El contexto por turno baja de forma medible: el ajuste de Hilos muestra cuántas herramientas quedan cargadas al empezar y los miles de tokens que se ahorran por sesión (`GET /api/settings/mcp-tools`, con `full_tokens` y `deferred_tokens`).
- El agente necesita un paso más (`tool_search`) para una herramienta que no está en el núcleo; las instrucciones del turno se lo indican y el índice de grupos reduce las búsquedas a ciegas.
- `tool_call` añade una capa de indirección que debe mantener el mismo control de ámbitos y recibos que la llamada directa; sus tests cubren visibilidad, modo y errores.
- Queda preparado el terreno para los conectores MCP de #439 (más fuentes en el mismo índice) y para los modos de hilo de #438 (chat frente a código), sin cambiar el protocolo ni el formato de la exposición.
