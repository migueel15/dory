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
## Evolution: 23 essential tools and native deferred loading per provider (2026-12-31)

- `coreTools` in `internal/mcp/toolset.go` is the single source of truth for Dory's essential tools: **23 in Code mode** (`ask_user`, `ask_user_async`, `request_secret`, `recall`, `remember`, `search`, `subagent_spawn`, `list_threads`, `get_thread`, `thread_send`, `list_models`, `thread_create`, `get_task`, `ensure_thread_task`, `save_task`, `plan_read`, `plan_write`, `plan_edit`, `create_issue`, `link_pull`, `start_service`, `list_services`, `stop_service`) and the **12 compatible ones in Chat mode**. Any new tool remains deferred unless explicitly added to `coreTools`.
- All four main providers (`claude`, `antigravity`, `codex`, `opencode`) declare `DeferredTools: true` and delegate deferred discovery of non-essential Dory tools and authorized connector tools to each provider's native mechanism when `mcp_deferred_tools` is enabled:
  - **Claude**: single `dory` server; essential tools carry `_meta["anthropic/alwaysLoad"] = true`, and `ToolSearch` stays enabled in Chat mode as well (`--tools WebSearch,WebFetch,ToolSearch`).
  - **Antigravity**: single `dory` server over ACP; essential tools carry `_meta["antigravity/alwaysLoad"] = true` in `tools/list`, while the rest remain deferred by default.
  - **Codex**: two disjoint logical servers derived from the same catalog — `dory` (`?tools=core`, with `omit_tools_from = ["code_mode", "deferred"]`) and `dory_extra` (`?tools=extra`, including authorized connectors, left to Code Mode / native discovery). *Known provider limit*: Codex enforces an internal global schema byte budget (~5 KB) for direct MCP tools; when `dory` exceeds it (e.g., 23 tools in Code mode), Codex loads the first ~9 tools alphabetically directly and defers the remaining ones to its own native discovery. Strict third-party tool mode (`code_mode_only_strict_3p_tools`) can also override `omit_tools_from`.
  - **OpenCode**: two disjoint logical servers — `dory` (`?tools=core`, with `codemode: false`) and `dory_extra` (`?tools=extra`, with default Code Mode). Both prefixes (`dory_` and `dory_extra_`) normalize to server `dory` in tool tracking and UI.
- `?tools=deferred` (`tool_search` + `tool_call`) remains available as a fallback for harnesses without native deferred loading and for external clients.
- The delegation rule (`subagent_spawn` from MCP `dory`, automatic result without polling, children never delegate, `thread_create` for independent chats) is always visible from the start of the turn, independent of `subagent_status` and `subagent_cancel`.
