# ADR-055: Modo de hilo

- Status: accepted
- Date: 2026-12-06

## Context

Todos los hilos de Dory nacían con un espacio de trabajo: repositorio, checkout o worktree, rama y una tarea vinculada. Un hilo conversacional no necesita nada de eso, pero hasta ahora heredaba el mismo agente con shell y edición de archivos, y veía el catálogo MCP completo de tareas, PRs, planes, terminales y dispositivos.

Separar una conversación general de una sesión de desarrollo no puede depender de convenciones en la interfaz, de una lista de herramientas escrita en cada arnés ni de un campo mutable que cambie a mitad del hilo. El tipo de hilo debe persistirse, replicarse, leerse igual desde la API, el MCP y la web, y sobrevivir a las versiones anteriores.

## Decision

- **Columna propia e inmutable.** `threads.mode` es `text NOT NULL DEFAULT 'code'` (migración `00045_thread_mode.sql`) con dos valores, `code` y `chat`. Un hilo nunca cambia de modo: `Threads.SetMode` acepta la misma elección y rechaza el cambio. Un valor vacío o desconocido se lee como `code`, de modo que una fila antigua o de un nodo sin actualizar nunca rompe.
- **Un único dominio del modo.** `internal/domain/threadmode` es el único paquete que conoce los nombres y lo que cada modo habilita. `ProfileFor(mode)` devuelve un `Profile` con `Workspace`, `HarnessPolicy` (`Shell`, `Edit`), `DoryTools` (grupos MCP) y `Connectors` (ámbitos de conector). `Parse` valida lo que llega de fuera y `Of` degrada a `code`.
- **El perfil manda al crear el hilo.** `app.Threads.Create` consulta el perfil: en `code` resuelve el checkout y publica el hilo con su espacio de trabajo; en `chat` rechaza explícitamente repositorio, rama, rama base y worktree, y descarta el proyecto para que nada lo arrastre a un workspace. El modelo de un chat nuevo sale de `chat_model` y, si no está configurado, del modelo por defecto. La ficha del hilo que recibe el agente omite carpeta, proyecto, repositorio y tarea en modo Chat. Los subagentes heredan el modo del hilo que los crea salvo que indiquen otro.
- **Contrato neutro en `harness`.** El arnés no depende de `threadmode`: cada turno lleva un `harness.ToolPolicy{NoShell, NoEdit}`, cuyo valor cero lo permite todo. `runtime.turnTools` traduce el perfil del modo a esa política. Los cuatro drivers la aplican con su propio mecanismo: Claude Code con `--disallowedTools` (`Bash`, `BashOutput`, `KillShell`, `Edit`, `Write`, `MultiEdit`, `NotebookEdit`); Codex con `sandbox: read-only`; OpenCode con permisos `deny` para `bash` y `edit`; y ACP rechazando las solicitudes de permiso de tipo `execute` y `edit`, `delete` o `move`.
- **Catálogo MCP por grupos.** `internal/mcp` registra cada herramienta de Dory en un grupo y sirve un servidor por conjunto de grupos, en caché. El conjunto es la intersección del perfil del modo con los ajustes del nodo (dispositivos y navegador). El modo se obtiene del hilo de la petición (`?thread=`); sin hilo o con uno desconocido se usa el perfil de código. El modo Chat expone `artifacts`, `memories`, `skills`, `ui`, `threads` y `browser`; el modo Código expone todos, incluidos `tasks`, `pulls`, `plans`, `services`, `terminal` y `devices`.
- **La web pregunta por capacidades.** `web/src/thread-mode.ts` expone `ThreadMode`, `threadMode()` (con vuelta a `code` ante cualquier valor raro) y `modeFeatures()`, que devuelve si hay workspace, git, terminal, archivos y tareas. La pantalla de inicio muestra el selector **Código / Chat**; el compositor, el panel lateral y el menú del hilo ocultan o cierran lo que el modo no ofrece, sin comparar la cadena `"chat"` en cada componente. La bandeja añade el filtro **Chats**.

### Relación con los siguientes trabajos

- **#439 (`ConnectorScope`: `personal` | `project`).** El perfil ya reserva el ámbito de los conectores: un chat solo puede usar conectores personales y un hilo de código, los de su proyecto. El filtrado real de conectores MCP por ámbito se implementa en #439; hasta entonces `Connectors` documenta la intención y no cambia el catálogo.
- **#440 (agrupación explícita de herramientas MCP).** La agrupación de `internal/mcp` es la base del filtrado por modo. #440 hará explícita y verificable esa agrupación, de forma que añadir una herramienta obligue a declarar su grupo y el modo que la expone.

## Consequences

- Un hilo nuevo puede ser una conversación general sin clonar un repositorio ni crear worktree o rama, sin shell y con menos herramientas, lo que reduce el riesgo de que el agente toque archivos o ejecute comandos.
- El modo se replica con el resto del hilo y es estable en todos los nodos, la API, el MCP, la web y los clientes antiguos.
- Añadir un modo nuevo obliga a tocar `threadmode` (perfil) y a decidir su política en los drivers que no la deriven del contrato; no basta con un valor nuevo en la columna. Añadir un grupo de herramientas obliga a decidir si el modo Chat lo ve.
- Los clientes y nodos anteriores a la migración se leen como `code`, así que un chat creado en un nodo actualizado no se degrada al abrirse en uno antiguo, pero tampoco se comporta como chat allí hasta actualizarlo.
- Descartado reutilizar `kind`: describe la intención del lanzamiento (`implement`, `plan`), no el tipo de hilo, y puede convivir con cualquiera de los dos modos.
- Descartado reutilizar `runtime_mode`: solo expresa permisos (`full-access`, `approval-required`) y no implica workspace, catálogo MCP ni capacidades de interfaz.
