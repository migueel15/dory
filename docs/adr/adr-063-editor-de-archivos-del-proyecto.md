# ADR-063: Editor de archivos del proyecto

- **Estado:** Aceptada
- **Fecha:** 2026-12-17

## Contexto

El explorador y editor de archivos existente opera solo sobre el espacio de trabajo de un hilo. Los proyectos también necesitan editar su carpeta compartida, sin depender de un hilo activo.

## Decisión

1. Añadir rutas espejo bajo `/api/projects/{id}/fs/...`, verificando que el proyecto exista y que su carpeta local esté disponible.
2. Reutilizar `files.Service` y `files.Root` para conservar el confinamiento, las versiones optimistas, la escritura atómica y los eventos SSE.
3. Resolver la raíz del proyecto desde su carpeta local o desde la ruta local de su repositorio. No usar runtime de hilo, *mesh forwarding* ni *fallback* a `$HOME`.

## Consecuencias

- Las operaciones de hilo y proyecto comparten la misma lógica de archivos y sus protecciones.
- El editor de proyecto solo está disponible en el nodo que tiene la carpeta local; no redirige operaciones a otros nodos.
