# ADR-047: Explorador y editor de archivos del hilo

- **Estado:** Aceptada
- **Fecha:** 2026-11-30
- **Issue:** #383

## Contexto

Los hilos de Dory trabajan sobre un directorio (worktree o checkout) en el nodo que los ejecuta, ya sea local o remoto vía mesh. Hasta ahora el panel lateral derecho ofrecía Cambios, Plan, Dispositivo, Navegador y Terminal, pero no permitía explorar el árbol de archivos, buscar texto ni editar archivos en tiempo real sin salir de Dory.

## Decisión

1. **Paquete de nodo `internal/files`**: es infraestructura local del nodo (como `internal/terminal` e `internal/browser`), no un servicio de `internal/app` (ADR-044). `api.Server` recibe un `*files.Service` inyectado desde `cmd/dory/main.go`.
2. **Enrutado por `Server.owned`**: todas las rutas cuelgan de `/api/threads/{id}/fs/...` bajo `s.owned(...)`, por lo que funcionan igual en hilos locales y en cores remotos vía `mesh.Forward`, incluido el stream SSE `/fs/events`.
3. **Confinamiento obligatorio en `files.Root`**: toda ruta es relativa a la raíz del hilo (`Runtime.Dir` o ruta del proyecto, sin *fallback* a `$HOME`), sin `..`, con `EvalSymlinks` verificado dentro de la raíz y con escrituras dentro de `.git/` prohibidas (`403 forbidden`).
   - **Excepción de lectura (2026-12-22)**: `GET /fs/file` y `GET /fs/pdf` aceptan también rutas absolutas, `~/`, `../` y enlaces simbólicos a cualquier archivo normal del nodo, para abrir las referencias del chat a archivos de fuera del hilo o de hilos sin carpeta. Fuera de la raíz son de solo lectura; las rutas de red de Windows (`\\servidor`) se rechazan, porque abrirlas envía las credenciales del usuario. Los PDF referenciados se abren como artefacto.
4. **Concurrencia optimista y escritura atómica**: cada lectura devuelve `version` (sha256 del contenido); cada escritura exige `expected_version` y responde `409 revision_conflict` si cambió en disco. Las escrituras se hacen mediante fichero temporal en la misma carpeta + `rename`, conservando permisos.
5. **Tiempo real con `fsnotify` y `Hub` por raíz**: un único watcher compartido por carpeta con conteo de suscriptores, *debounce* de ~150 ms, exclusión de `node_modules`/`.git` (salvo `.git/` no recursivo para detectar cambios de `index`/`HEAD`) y directorios ignorados por git, y límite de 5 000 directorios con modo `overflow` que degrada a refresco periódico de 5 s.
6. **Frontend con CodeMirror 6 bajo demanda**: la pestaña **Archivos** en `SidePanel` se mantiene montada (`KEEP_MOUNTED`) para conservar pestañas y buffers; el editor (`CodeEditor`) y la vista de diferencias (`DiffView` con `@codemirror/merge`) se cargan con `React.lazy` junto a `@replit/codemirror-vim`.

## Consecuencias

- Los archivos ignorados por `.gitignore` y ocultos son siempre visibles en el árbol (atenuados), mientras que la búsqueda global respeta `.gitignore` por defecto con opción de incluirlos.
- El bundle inicial de la web no crece con CodeMirror ni sus gramáticas hasta que el usuario abre un archivo.
- Si el agente modifica un archivo abierto sin ediciones locales, el editor se actualiza con un diff mínimo preservando cursor y scroll; si hay ediciones locales sin guardar, se ofrece *Recargar*, *Ver diff*, *Combinar* (`merge3`) o *Mantener lo mío*.
