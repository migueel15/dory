# ADR-066: Soporte de MCP Apps (`ext-apps`) en la pasarela y el chat

- Status: accepted
- Date: 2026-12-24

## Context

Los servidores MCP conectados a la pasarela centralizada de Dory (ADR-055 y ADR-064) pueden declarar recursos interactivos `ui://...` siguiendo la extensión oficial `modelcontextprotocol/ext-apps` (`io.modelcontextprotocol/ui`). Dory ya cuenta con `render_html` (ADR-031), Mermaid/Vega-Lite (ADR-053) y artefactos ejecutables `app` (ADR-054), pero necesitaba un *host* estándar para renderizar interfaces interactivas servidas por conectores externos sin introducir widgets propietarios.

## Decision

- **Pasarela MCP y malla mTLS (`internal/connectors`, `internal/mcp`)**: `connectors.Tool` conserva `_meta.ui.resourceUri`, `_meta.ui.visibility` y `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`). `Gateway.ReadResource` lee recursos `ui://...` con contenido `text/html` (hasta 2 MB) y los reenvía al nodo propietario mediante `POST /peer/v2/connectors/{id}/resource`. Al invocar una herramienta con `UIResourceURI`, la pasarela añade una referencia ligera `mcp_app` al resultado para que el chat la detecte sin almacenar el HTML en la base de datos.
- **API HTTP aislada (`internal/api`)**: `GET /api/connectors/{id}/ui-resource?uri=...` sirve el HTML con `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups` (origen opaco `null`). `GET /api/connectors/{id}/tools` expone metadatos de seguridad y `POST /api/connectors/{id}/call` reenvía llamadas estrictamente acotadas al conector dueño del recurso.
- **Host en el chat (`web/src/features/chat`)**: `McpAppCard` se muestra inline fuera del bloque plegado de herramientas (como `HtmlCard`) con vista a pantalla completa en `VisualLightbox`. Un puente JSON-RPC 2.0 sobre `postMessage` (`mcp-app-bridge.ts`) implementa `ui/initialize`, `ui/notifications/initialized`, `ui/notifications/size-changed`, `ui/request-display-mode`, `ui/open-link`, `resources/read` y `tools/call` con límites de tamaño (256 KB) y concurrencia (16 peticiones).
- **Confirmación de escritura**: solo las herramientas con `readOnlyHint === true` se ejecutan automáticamente desde el iframe; el resto exige confirmación explícita del usuario mostrando la herramienta y sus argumentos.

## Consequences

- Cualquier servidor MCP HTTP o stdio conectado a Dory puede renderizar interfaces interactivas que siguen funcionando incluso tras finalizar el turno del agente y entre nodos de la malla.
- El origen opaco aísla el HTML externo de las cookies y la API de Dory; las llamadas de escritura requieren aprobación explícita.
