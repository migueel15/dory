# ADR-053: Visuales en las respuestas con Mermaid y Vega-Lite

- **Estado**: accepted
- **Fecha**: 2026-12-05
- **Issue**: #429

## Contexto

Hasta ahora, para mostrar un diagrama o un gráfico en el chat el agente tenía que construir una página HTML completa, comprobarla con `html_preview` y mostrarla con `render_html` (ADR-031). Ese flujo funciona bien para maquetas e interfaces a medida, pero tiene tres fricciones para visuales cotidianos:

1. Depende de herramientas MCP (`html_preview` / `render_html`), que no todos los proveedores o configuraciones tienen siempre a mano.
2. Las tarjetas de `render_html` aparecen encima de la respuesta, no intercaladas en el punto exacto de la explicación.
3. Requiere escribir HTML/CSS/JS a mano en lugar de usar formatos declarativos que los modelos ya dominan.

## Decisión

Renderizar bloques de código cercados con las etiquetas `mermaid` (diagramas) y `vega-lite` / `vegalite` (gráficos de datos) directamente dentro del renderizador de Markdown (`web/src/components/markdown.tsx`), con:

- **Carga diferida** mediante `import()` dinámico de `mermaid` y `vega-embed`, para mantener el bundle principal ligero.
- **Modo seguro**: Mermaid usa `securityLevel: "strict"` y valida con `mermaid.parse` antes de renderizar; Vega-Lite rechaza cualquier clave `url` en la especificación (`checkVegaSpec`) y pasa un `loader` que bloquea peticiones externas. Los datos deben ir inline en `data.values`.
- **Streaming sin parpadeos**: el contexto `MdStreaming` indica si el mensaje sigue llegando; durante el streaming se aplica un *debounce* (~250 ms) y los errores transitorios mantienen el estado "Dibujando…" en lugar de mostrar un fallo prematuro. Al terminar el streaming, un bloque inválido muestra el código original con un aviso.
- **Tema de Dory**: ambos renderizadores comparten la paleta claro/oscuro de `internal/htmlrender/htmlrender.go` y reaccionan a cambios de tema con `useTheme()`.
- **Instrucción común**: `internal/runtime/instructions.go` incluye una sección sin dependencias de herramientas (`needs: nil`) que guía a todos los agentes sobre cuándo usar `mermaid` y `vega-lite`, acotando `render_html` a maquetas y páginas interactivas que estos formatos no expresan.

## Consecuencias

- Cualquier proveedor (Claude, Codex, OpenCode, etc.) puede intercalar diagramas y gráficos interactivos (tooltips, zoom, sliders/desplegables ligados a `params`) en sus respuestas sin tocar el protocolo MCP ni `layout()`.
- `render_html` (ADR-031) queda enfocado a maquetas y páginas HTML a medida.
- La paleta de colores se mantiene sincronizada entre `internal/htmlrender/htmlrender.go` y `web/src/components/visual-block.tsx`.
- Quedan fuera de alcance los formularios/acciones que devuelven eventos al agente (A2UI / MCP Apps), los formatos propietarios de gráficos y las tablas ordenables.
