# ADR-054: Artefactos ejecutables (`app`)

- Status: accepted
- Date: 2026-12-05

## Context

Los agentes necesitan crear aplicaciones React interactivas que se muestren en el panel lateral del hilo sin escribir ficheros en el repositorio ni levantar servidores externos. El código debe vivir en Dory como artefacto (ADR-050), replicarse por la malla y ejecutarse de forma aislada. Para páginas HTML puntuales en el chat ya existe `render_html` (ADR-031), por lo que no hace falta un segundo tipo `html` redundante.

## Decision

- Se añade un único tipo de artefacto ejecutable al registro: `app`, compuesto por un fichero TSX con `export default` compilado en Go con `esbuild` (`github.com/evanw/esbuild/pkg/api`, loader TSX y JSX automático). La validación sintáctica ocurre al crear o guardar; los errores se devuelven al agente con línea y columna.
- Un paquete dedicado (`internal/appartifact`) compila TSX→ESM y monta el documento HTML a partir de `htmlrender.Document`, un `importmap` y un script de arranque que monta el componente con `createRoot` y reenvía errores (`window.onerror`, `unhandledrejection`) al padre por `postMessage`.
- La ruta `GET /api/artifacts/{id}/render?theme=` sirve el documento con cabecera `Content-Security-Policy: sandbox allow-scripts allow-popups`, lo que fuerza un origen opaco (`null`) sin acceso a cookies ni a la API de Dory.
- Estrategia mixta de librerías: `react`, `react-dom`, `lucide-react` y `recharts` se preempaquetan como módulos ESM embebidos (`go:embed`) y se sirven en `/api/artifact-libs/...` para funcionar sin conexión. Cualquier otro import bare se resuelve contra `https://esm.sh/<pkg>@<versión>` exigiendo versión fija.
- `html_preview` acepta `artifact_id` para abrir la ruta de render en el Chromium del nodo y devolver PNG, altura y consola (incluidos errores de arranque).
- El estado persistente de una app vive en una tabla replicada aparte (`artifact_data`: `artifact_id`, `key`, `value`, `updated_at`, `deleted`) con última escritura por clave, límites de 64 KB por valor y 5 MB por artefacto, sin ensuciar `body` ni el historial de revisiones. El arranque expone `window.dory.storage.{get,set,delete,list}` por `postMessage` y el panel lateral reenvía las peticiones a `GET/PUT/DELETE /api/artifacts/{id}/data[/{key}]`. Archivar conserva los datos; purgar los borra.

## Consequences

- Las apps React cargan al instante y sin red para el conjunto base de librerías, y siguen pudiendo usar paquetes externos con versión fija.
- El origen opaco aísla el código generado por agentes; la única vía de salida hacia Dory es el puente acotado de `window.dory.storage`.
- Quedan fuera de alcance las apps multipágina/multifichero, servidores Vite y WebContainers.
