# ADR-051: Pizarra como artefacto con Excalidraw

- Status: accepted
- Date: 2026-12-04

## Context

Hace falta una pizarra que el usuario dibuje en Dory y en la que los agentes trabajen por MCP, no solo mirando una captura. Se valoraron tldraw y Excalidraw.

## Decision

- La pizarra es el tipo de artefacto `whiteboard` (ADR-050) y usa Excalidraw (MIT). Su escena es un array plano de elementos JSON; el editor completa al cargarlos los campos que falten (orden, medidas del texto, vínculos). El servidor puede crear elementos mínimos sin depender de las migraciones de la librería. tldraw obligaría a generar en Go registros con índices fraccionarios y texto enriquecido que cambian entre versiones.
- `body` guarda `elements` y lo propio de la pizarra en `appState`, con un elemento por línea para que el historial muestre un diff por elemento. Los elementos borrados se guardan como marcas durante 24 horas para que un editor abierto aprenda el borrado al fusionar.
- Los agentes leen un resumen de los elementos y escriben operaciones simplificadas (`artifact_whiteboard_apply`) que el servidor traduce a elementos: formas con etiqueta, flechas entre ids, marcos y colocación relativa.
- El editor fusiona por elemento, y gana la `version` mayor (`reconcileElements`). Un guardado con revisión antigua se fusiona y se repite.
- El PNG para los agentes lo exporta el editor tras asentarse la pizarra y es un fichero local del nodo, no replicado.
- Las imágenes pegadas quedan desactivadas hasta que vayan en blobs; nunca irán en `body`.

## Consequences

- El servidor no dibuja: sin un editor abierto, `artifact_whiteboard_image` puede devolver un PNG anterior a la revisión actual.
- Las fuentes de Excalidraw se cargan de su CDN; sin conexión usa las del sistema.
