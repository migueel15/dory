# MCP

Cada nodo sirve un MCP en `http://127.0.0.1:7700/mcp`. Los hilos gestionados por Dory reciben la conexión automáticamente con una credencial vinculada a su identificador. Para otros clientes, crea un token con `dory token create --scopes write`.

El hilo es la unidad mínima de trabajo y puede tener varias PRs sin que exista una tarea. La tarea agrupa hilos y puede representar una issue de GitHub. Dory calcula la columna del tablero a partir del estado de la tarea, la issue, el plan, los hilos y sus PRs.

## Errores
Todos los errores de Dory llevan un código estable, un mensaje técnico en inglés y, a veces, parámetros (`internal/apperr`). La API HTTP responde `{"error":{"code","message","params"}}`; un error que no es de dominio es siempre un 500 `internal` con el mensaje genérico `internal error`, y su texto solo va al registro. La web elige el texto en español a partir del código (`web/src/lib/errors.ts`).

Una herramienta que falla devuelve un resultado con `isError` y el texto `<código>: <mensaje>`, seguido de los parámetros en JSON si los hay, por ejemplo `invalid_argument: thread_send needs text`. Los agentes pueden decidir por el código.

## Sesiones gestionadas

Al enviar un turno, Dory comprueba el catálogo MCP con la credencial de ese hilo y envía por el canal de sistema del arnés las instrucciones sobre las herramientas y la ficha del hilo: hilo, carpeta, rama, proyecto, repositorio y tarea vinculada con su issue y PR. La ficha se rehace en cada turno, así que un cambio de tarea aparece en el siguiente. Con ella el agente no necesita `session_start` para empezar. Si falla la comprobación, el envío devuelve un error con el proveedor y el motivo. El catálogo del nodo refleja sus ajustes, por ejemplo la disponibilidad de las herramientas de dispositivos.

| Arnés | Registro de `dory` | Sesión |
|---|---|---|
| Codex | Configuración HTTP de `app-server` y bearer en el entorno | `thread/start` o `thread/resume` |
| Claude Code | `--mcp-config` con un encabezado HTTP que referencia una variable de entorno | Nueva sesión o `--resume` |
| OpenCode v2 | Registro en memoria por la API del servidor del hilo. Dory espera el estado conectado | El servidor abre o retoma la sesión por su API |
| Antigravity | `mcpServers` en `session/new` o `session/load`. Usa HTTP cuando el arnés lo anuncia y el puente stdio de Dory en los demás casos | ACP conserva la sesión tras iniciar el turno |

Con el mismo arnés, cambiar el modelo conserva el identificador de sesión. Al cambiar de arnés, el siguiente turno abre una sesión en el destino y lleva la solicitud nueva junto con un extracto del texto visible del hilo. Dory prioriza la petición anterior más reciente y la inicial dentro de 16 KB. Si el destino conservaba un proceso de una visita anterior, Dory lo cierra para abrir la sesión nueva y se detienen los servicios que dependan de ese proceso.

Para probar el flujo desde escritorio, prepara perfiles de cliente con acceso al modelo y sin MCP manual. En un hilo nuevo, pide al agente usar `session_start` y abrir la URL de un mockup local con `browser_open`. Comprueba la pestaña activa con `browser_tabs` y en el panel del mismo hilo. Envía otro turno después de reanudar, cambia de Codex a Claude y pide que continúe la tarea y consulte el catálogo de nuevo. La comprobación local del transporte y los tests de traspaso cubren partes de este recorrido. La prueba completa requiere cuentas de proveedor y escritorio.

La comprobación de transporte con perfiles limpios y un MCP local de prueba alcanzó el catálogo en Codex 0.171.0, Claude Code 2.1.330 y Antigravity 1.5.14 mediante stdio. OpenCode 2.3.2 informó del estado conectado desde el servidor que inicia Dory. Queda por comprobar la reanudación y el cambio de proveedor con modelos autenticados, incluido el panel de escritorio.

## Modo del hilo

El catálogo de Dory se filtra según el modo del hilo ([ADR-055](adr/adr-055-modo-de-hilo.md)). Dory sirve un servidor por conjunto de grupos y lo elige por el hilo de la petición (`?thread=`); sin hilo, o con uno desconocido, aplica el perfil de código. El modo se fija al crear el hilo y no cambia.

| Grupo | Herramientas | Código | Chat |
|---|---|---|---|
| `tasks` | `session_start`, proyectos, repositorios, carpetas, tareas y dependencias | sí | no |
| `pulls` | `create_issue`, `list_pulls`, `get_pull`, `create_pull`, `link_pull`, `unlink_pull`, `update_pull`, `review_pull`, `merge_pull` | sí | no |
| `plans` | `plan_read`, `plan_write`, `plan_edit` | sí | no |
| `artifacts` | Artefactos, documentos, pizarras y PDF | sí | sí |
| `memories` | `remember`, `recall`, `search` | sí | sí |
| `skills` | Catálogo y edición de skills | sí | sí |
| `ui` | `ask_user`, `ask_user_async`, `request_secret`, `html_preview`, `render_html`, `show_image`, `show_video`, `generate_image` | sí | sí |
| `diagnostics` | `dory_diagnostics`, `dory_screenshot` | sí | sí |
| `services` | `start_service`, `list_services`, `stop_service` | sí | no |
| `threads` | `list_models`, `list_threads`, `get_thread`, `thread_configure`, `thread_send`, `thread_create`, `list_environments`, `subagent_*`, `thread_stop`, `thread_archive` | sí | sí |
| `automations` | `automation_*` según los permisos del hilo | sí | sí |
| `terminal` | Terminales del hilo | sí | no |
| `browser` | Navegador del hilo | sí | sí, si el nodo lo permite |
| `devices` | Dispositivos Android | sí, si el nodo lo permite | no |

`thread_create` y `subagent_spawn` aceptan un `mode` opcional (`code` o `chat`). Sin él, el hilo nuevo hereda el modo de quien lo crea. Un chat no tiene espacio de trabajo: no hay repositorio, rama ni worktree. Para continuar en otro proyecto se crea un hilo con `thread_create`, el proyecto de destino en `project`, `mode: "code"` y un resumen en `prompt`. El hilo original conserva su carpeta, rama y tarea. Un chat puede crear un hilo de código con `mode: "code"` y su `project`.

### Credencial del hilo en Automatizaciones

Las herramientas `automation_*` requieren la credencial vinculada al hilo. El servidor comprueba los [permisos efectivos](automatizaciones.md#permisos-del-agente) en cada llamada. Un token de cuenta con un identificador de hilo en la URL no acredita a ese hilo.

Con acceso total, la misma credencial permite usar las rutas de `/api/automations` con `?thread=<hilo autenticado>`. El listado devuelve toda la malla. Para ver solo las suscripciones de otro hilo añade `&thread_id=<destino>`. La interfaz con sesión sigue usando `?thread=<destino>` como filtro. El cuerpo de creación o sustitución distingue `thread_id` (suscripción), `node_id` (evaluador) y los destinos de cada acción. En HTTP, omitir `thread_id` al crear produce una regla independiente. El recurso `GET /api/automations/options` acepta `node_id` e `include_threads=true`.

## Carga diferida

Con el ajuste **Cargar herramientas bajo demanda** activado (`mcp_deferred_tools`, activo por defecto), Dory reduce el contexto de cada turno. El catálogo completo ronda el centenar de herramientas, y la mayoría de turnos usan unas pocas: el resto solo cuesta tokens en la lista de herramientas.

| Arnés | Cómo recibe el catálogo |
|---|---|
| Claude Code | Carga diferida nativa (`DeferredTools`): Dory le envía el catálogo entero y su `ToolSearch` lo deja detrás de la búsqueda que ya trae el arnés |
| Codex | Recibe `?tools=deferred` en la URL del MCP y solo ve el núcleo, `tool_search` y `tool_call` |
| OpenCode v2 | Igual que Codex: `?tools=deferred` |
| Antigravity | Igual que Codex: `?tools=deferred` |

El núcleo son trece herramientas que casi todo turno necesita: `get_task`, `ensure_thread_task`, `save_task`, `plan_read`, `plan_write`, `plan_edit`, `recall`, `remember`, `search`, `ask_user`, `ask_user_async`, `request_secret` y `create_issue`. Con la exposición diferida se registran siempre que su ámbito incluya el modo del hilo, junto a las dos herramientas de búsqueda.

- `tool_search` busca en el catálogo que no está cargado. Su descripción es un índice ligero con cada grupo visible, su número de herramientas y su propósito (`tasks`, `pulls`, `plans`, `artifacts`, `memory`, `skills`, `ui`, `services`, `threads`, `terminal`, `browser`, `devices`). Acepta palabras — coincidencia léxica sin dependencias sobre nombre, grupo, descripción y propiedades del esquema — o `select:nombre1,nombre2` para pedir herramientas exactas. Devuelve hasta 5 por defecto (20 como máximo) con su esquema de entrada y cuántas quedaron fuera.
- `tool_call` ejecuta una de esas herramientas con `{name, arguments}`. Solo acepta herramientas visibles en el modo del hilo, aplica el mismo control de ámbitos que la llamada directa y devuelve el resultado con su recibo cuando la herramienta escribe. Una herramienta inexistente o fuera del modo responde `not_found`.

El filtrado por modo es el mismo en la exposición completa y en la diferida. Un modo `code` ve los grupos con `ScopeCode`, y un modo `chat` los de `ScopeChat`; los grupos de terminal y servicios quedan en `ScopeCode`, preparados para separar los hilos de chat de los de código en #438. El esquema de ámbitos por grupo y el índice sin dependencias (`internal/mcp/toolindex`) son el contrato que los conectores externos de #439 reutilizan con sus propias fuentes. La decisión está en [ADR-055](adr/adr-055-carga-diferida-de-herramientas-mcp.md).

## Catálogo

| Herramienta | Qué hace |
|---|---|
| `session_start` | Índice para clientes sin ficha de hilo: proyectos, títulos de memorias globales y, si encuentra el proyecto (por id, slug, remoto o ruta), sus repositorios, tareas abiertas resumidas y títulos de memorias |
| `list_projects`, `get_project` | Lista proyectos (con `include_archived` también los de la papelera) o consulta uno por `project_id` con sus repositorios y rutas por nodo |
| `create_empty_project`, `link_project_repository` | Crea un proyecto por nombre y vincula un remoto a un proyecto sin repositorio. La vinculación conserva la carpeta local |
| `update_project` | Cambia solo los campos enviados. Admite nombre, slug, descripción, icono (`ph:Rocket`, `emoji:🚀`, `mono:AB`) y color (`blue`, `green`, `amber`, `red`, `violet`, `pink`, `cyan`). `board_scope` elige las issues del Kanban (`mine`, `mine_or_unassigned`, `all`, `none`). Una cadena vacía restablece el icono, el color o el filtro |
| `archive_project`, `restore_project` | Archiva sin borrar archivos o restaura por ID mientras el proyecto siga en la papelera |
| `list_project_folders`, `get_project_checkout`, `list_github_repositories` | Explora carpetas, consulta el remoto y la rama de una carpeta o lista repositorios de GitHub en el nodo del hilo o el indicado en `environment` |
| `set_project_path` | Asigna una carpeta existente por ruta absoluta a un proyecto de carpeta en `environment`. `get_project` devuelve estas rutas en `folders`. En `get_project_checkout`, `path` identifica la carpeta y `git_root` la raíz Git detectada |
| `set_repository_path` | Elige la carpeta Git de un `repository_id` en un entorno. Con `path: ""` quita la asociación y conserva los archivos |
| `create_project` | Registra una carpeta existente con `path` (Git opcional, conserva las subcarpetas) o clona un remoto en este nodo u otro conectado (`environment`, `path`, `name`, `slug`, `description`, `default_branch`); sin `path`, clona en la carpeta de proyectos del nodo (`projects.root`, por defecto `~/repos`) |
| `list_tasks` | Índice de tareas con id, título, columna, rama, issue, PR y bloqueos; filtra por proyecto, issue o abiertas |
| `get_task` | Una tarea con descripción, columna, rama, estado de la PR, hilos, plan vigente y dependencias |
| `save_task` | Cambia el objetivo, la issue o el estado compartido (`inbox`, `ready`, `validating`, `done`, `cancelled`). También permite crear tareas y añadir dependencias con `depends_on`. Una PR vigente abierta o en borrador impide marcar la tarea como hecha. |
| `set_task_project` | Vincula una tarea a un proyecto o la desvincula (sin `project_id`); acepta id o slug y reajusta el repositorio |
| `create_issue` | Crea una issue de GitHub. Puede convertir una tarea interna o vincular un hilo sin tarea a la nueva tarea. Si la tarea ya tiene issue, crea otra tarea y conserva la asignación del hilo. |
| `ensure_thread_task` | Reutiliza o crea una tarea. Usa `task_id` para incorporar el hilo a un objetivo existente o `issue_number` para adoptar una issue en un hilo sin tarea. El campo `pr_number` se conserva por compatibilidad. |
| `create_pull`, `link_pull`, `list_pulls` | Crea una PR desde el hilo o vincula una existente por repositorio y número. La lista puede incluir vínculos de ciclos anteriores. |
| `link_thread` | Vincula un hilo (por defecto el actual) a una tarea existente del mismo proyecto; si ya tiene otra, exige `replace` |
| `unlink_thread` | Desvincula un hilo (por defecto el actual) de su tarea |
| `get_thread` | [Lee el historial y los mensajes completos](#lectura-de-mensajes-con-get_thread) de un hilo local o remoto. Sin `thread_id` usa el hilo actual |
| `list_task_threads` | Hilos de una tarea con su título, nodo, estado y rama |
| `add_task_dependency` | Marca que una tarea espera a otra; rechaza autodependencias y ciclos |
| `remove_task_dependency` | Quita una tarea de las bloqueantes de otra |
| `plan_read` | Lee el plan de una tarea: un documento Markdown con su número de revisión |
| `plan_write` | Escribe el plan entero para empezarlo; reescribir uno existente exige la `revision` leída y falla si el plan cambió desde entonces |
| `plan_edit` | Aplica en lote y de forma atómica una lista `edits` de reemplazos `{old, new}` en el plan en un único guardado; cada `old` debe aparecer una sola vez en el plan actual y sin solaparse. Admite `revision` opcional |
| `artifact_list` | Artefactos sin su cuerpo; filtra por proyecto, `scope` (`project`, `general`, `thread`), tipo, texto o papelera |
| `artifact_read` | Un artefacto y su revisión: entero, solo sus encabezados (`outline`) o una sección (`section`). En una pizarra devuelve por defecto un resumen de sus elementos (`id`, tipo, posición, tamaño, etiqueta, colores, marco, `from`/`to` de las flechas); `mode: full` da el JSON de Excalidraw |
| `artifact_create` | Crea un artefacto (`document`: Markdown; `whiteboard`: pizarra Excalidraw), general o de proyecto, vinculado al hilo actual salvo `link_thread: false` |
| `artifact_whiteboard_apply` | Aplica en orden operaciones `add`, `update` y `delete` a una pizarra: formas con etiqueta (`rectangle`, `ellipse`, `diamond`), `text`, `arrow` y `line` entre dos elementos, y `frame` con hijos. Admite colocación relativa (`below`, `above`, `right_of`, `left_of`) y `revision` opcional. Las flechas siguen a los elementos que unen y el marco crece con sus hijos |
| `artifact_whiteboard_view` | Muestra y selecciona unos elementos de la pizarra abierta (o la pizarra entera) y la abre en el panel del hilo |
| `artifact_whiteboard_image` | Ruta local del PNG de la pizarra entera, que el agente abre con su herramienta de leer imágenes para ver la letra y los dibujos a mano; indica si su revisión es la actual. `artifact_read` ya incluye esa ruta (`image`) y un aviso cuando hay trazos a mano |
| `artifact_write` | Reescribe el contenido entero; exige la `revision` leída. Admite `title` opcional para renombrarlo a la vez |
| `artifact_edit` | Aplica en lote y de forma atómica una lista `edits` de reemplazos `{old, new}` en un único guardado; cada `old` debe aparecer una sola vez en el contenido actual y sin solaparse. Admite `revision` y `title` opcionales |
| `artifact_rename` | Cambia el título de un artefacto sin alterar su cuerpo ni su revisión |
| `artifact_history` | Historial reciente de versiones de un artefacto (revisión, título, autor, fecha y líneas añadidas/eliminadas, sin el cuerpo); los guardados seguidos del mismo autor se agrupan y las versiones antiguas se podan |
| `artifact_diff` | Diff unificado compacto entre dos revisiones de un artefacto (por defecto, la última frente a la anterior conservada); desde una revisión agrupada empieza en la conservada más cercana |
| `artifact_link` | Vincula un artefacto al hilo actual |
| `artifact_unlink` | Lo desvincula del hilo actual |
| `remember` | Guarda o actualiza una memoria global, de proyecto o de nodo, con tipo, título y labels. Sin alcance, usa el proyecto del hilo; el mismo título en el mismo alcance actualiza la memoria existente |
| `recall` | Busca memorias por texto, proyecto, labels o tipo; filtra antes de limitar y devuelve 8 por defecto (`limit`). Con `id` lee una memoria completa |
| `search` | Busca en tareas y memorias |
| `ask_user` | Pregunta al usuario; el hilo queda esperando su respuesta |
| `ask_user_async` | Publica una pregunta y vuelve al momento con `{"accepted":true,"request_id":"..."}`; el hilo no espera y la respuesta llega después como entrada del usuario ([ADR-060](adr/adr-060-preguntas-asincronas.md)) |
| `html_preview` | Comprueba una página HTML antes de mostrarla: la abre en el Chromium del nodo con el tema de Dory y devuelve una captura PNG, `content_height` y la consola. Acepta `html` o `path` (ruta absoluta `.html`), `width` (728 por defecto) y `light` |
| `render_html` | Muestra una página HTML (`html` o `path`, `title`, `height`) en el hilo, encima de la respuesta, para maquetas o páginas interactivas que los bloques Markdown `mermaid` y `vega-lite` ([ADR-053](adr/adr-053-visuales-mermaid-vega-lite.md)) no pueden expresar. Se guarda como adjunto del hilo en `<datos>/attachments/<hilo>/`; el mensaje solo lleva `{attachment_id, title, height}` y la web la carga de `GET /api/threads/{id}/renders/{id}` en un iframe aislado (`sandbox="allow-scripts allow-popups"`, también como CSP) que ajusta la altura al contenido. Hasta 512 000 bytes |
| `show_image` | Muestra una imagen local o generada (`path`, `title` opcional) en el hilo como tarjeta inline con visor a pantalla completa, apertura y descarga. Valida el tipo MIME (`png`, `jpg`, `webp`, `gif`, `avif`, `svg`), la guarda como adjunto del hilo en `<datos>/attachments/<hilo>/` y devuelve `{image_render: {attachment_id, name, title}}` |
| `show_video` | Muestra un vídeo local (`path`, `title` opcional) en el hilo como tarjeta inline con reproducción, apertura y descarga. Admite solo `.webm` y `.mp4`, comprueba también el contenido (cabecera WebM `1A 45 DF A3` o caja `ftyp` de MP4) y hasta 25 MB; lo guarda como adjunto del hilo en `<datos>/attachments/<hilo>/` y devuelve `{status: "shown", video_render: {attachment_id, name, title}}` |
| `generate_image` | Genera o edita una imagen a partir de `prompt` (con `title`, `aspect_ratio`, `size`, `reference_image`, `provider` y `model` opcionales) usando el proveedor configurado en Ajustes (`codex` o `gemini`), la guarda como adjunto del hilo y devuelve `{status: "shown", image_render: {attachment_id, name, title}, provider, model}` para mostrarla inline en el chat |
| `thread_archive` | Archiva un hilo con sus subagentes y conserva sus carpetas. Archiva varios en una sola llamada con `thread_ids`, con `all` o con los filtros `projects`, `environments` y `providers`. Cada filtro es una lista: basta con cumplir uno de sus valores, y hay que cumplir todos los filtros indicados. Los filtros se aplican al hilo principal y sus subagentes van con él. En lote no detiene turnos en marcha, sigue aunque alguno falle y devuelve `archived`, `skipped` (`already_archived` o `active`) y `failed` con el motivo. Si un nodo no es alcanzable, sus hilos restantes fallan sin esperar uno a uno. El hilo que llama solo entra si aparece en `thread_ids`, y se archiva al acabar su turno (`scheduled`); `all` y los filtros lo dejan fuera |
| `automation_list` | Lista las reglas visibles con su estado y problemas. Admite `thread_id` para filtrar suscripciones, `subscriptions_only` y `active_only` |
| `automation_options` | Con acceso total, lista nodos, proyectos, grupos y webhooks genéricos. Usa `include_threads: true` para ver hilos y `node_id` para consultar proveedores, modelos y razonamiento del destino |
| `automation_create` | Sin `thread_id` suscribe el hilo actual, salvo si hay una acción `new_thread`. Usa `thread_id: ""` para una regla independiente y un identificador para suscribir otro hilo con acceso total. Tras suscribirse a la CI, el agente termina el turno |
| `automation_update` | Conserva los campos omitidos. Al reemplazar `actions`, conserva los identificadores de las acciones que sigan vigentes. Con acceso total, `node_id` elige el evaluador de reglas independientes al crear o editar |
| `automation_pause`, `automation_resume`, `automation_delete` | Pausan, reanudan o eliminan una regla visible por `id` |
| `automation_test`, `automation_runs`, `automation_cancel_run` | Prueba de aviso, historial del evaluador y cancelación de una ejecución pendiente por `id` de regla y `run_id`. La prueba y la cancelación individual requieren acceso total |
| `request_secret` | Pide al usuario contraseñas, tokens u otros datos privados con un formulario en el composer; los valores se guardan en archivos `0600` de `<datos>/secrets/files` (borrados a las 24 h) y el agente solo recibe sus rutas |
| `tool_search` | Busca en el catálogo MCP que no está cargado, por palabras o con `select:nombre1,nombre2`, y devuelve hasta 5 herramientas con su esquema (`limit`, 20 como máximo). Solo existe en la exposición diferida ([Carga diferida](#carga-diferida)) |
| `tool_call` | Ejecuta una herramienta encontrada con `tool_search` pasando `{name, arguments}`; respeta los ámbitos y los recibos de la llamada directa y solo admite herramientas visibles en el modo del hilo. Solo existe en la exposición diferida |

## Lectura de mensajes con `get_thread`

En Chat y Código, `get_thread` está disponible desde el primer turno incluso con carga diferida. Solo muestra mensajes de `user` y `assistant`. Usa `list_threads` para localizar el hilo y conserva el mismo `thread_id` en todas las llamadas.

| Objetivo | Argumentos de ejemplo |
|---|---|
| Ver los 5 últimos mensajes | `{"thread_id":"h1"}` |
| Leer los 3 anteriores a `m7` | `{"thread_id":"h1","before_id":"m7","messages":3}` |
| Leer el principio de `m9` | `{"thread_id":"h1","message_id":"m9"}` |
| Continuar si la primera página indica `next_offset: 16000` | `{"thread_id":"h1","message_id":"m9","offset":16000}` |

**Historial.** Cada ventana está en orden cronológico. Si hay mensajes anteriores, usa `next_before_id` como `before_id` en la llamada siguiente. El mensaje de referencia queda excluido. Para reconstruir la conversación, antepón cada ventana a las ya leídas.

**Vista previa.** Cada elemento de `messages` incluye `id`, `role`, `created_at`, `chars` (longitud total) y `truncated`. Si el texto supera 4000 caracteres, `text` muestra los primeros 4000 seguidos de `…`. La consulta inicial también devuelve la última respuesta del asistente en `last_result`, aunque quede fuera de la ventana, con `last_result_id`, `last_result_chars` y `last_result_truncated`. Las consultas con `before_id` omiten ese resultado.

**Texto íntegro.** Pasa el `id` del mensaje o `last_result_id` como `message_id` y omite `messages` y `before_id`. Empieza en `offset` 0. Concatena únicamente los campos `text` de las páginas, que contienen hasta 16 000 caracteres sin marcas añadidas. Repite con `next_offset` como nuevo `offset` hasta que desaparezca. Las longitudes y posiciones cuentan puntos de código Unicode. El MCP omite las cadenas vacías, así que un `text` ausente equivale a texto vacío. Un ID oculto, ajeno al hilo o inexistente devuelve `not_found`.

**Otros nodos.** Dory consulta al propietario por la malla. Si no puede obtener los mensajes, el resumen conserva los metadatos disponibles y devuelve `messages: []` con `messages_error`. Las consultas con `message_id` o `before_id` propagan el error. La [ADR-081](adr/adr-081-lectura-de-mensajes-por-mcp.md) detalla el transporte.

## Conectores MCP

Dory es la pasarela MCP central de los conectores que autorizas. En lugar de configurar cada servidor MCP remoto en cada arnés y en cada nodo, registras el conector una vez en Dory y sus herramientas aparecen en el mismo servidor MCP `dory` que ya usan todos los arneses (`/mcp?thread=`). No hay que tocar su configuración: Claude Code, Codex, OpenCode, Antigravity y los clientes externos con token heredan la autenticación y los permisos del hilo.

Cada herramienta de un conector se expone con el espacio de nombres `<slug>__<tool>` (doble guion bajo; ninguna herramienta propia lo usa). Por ejemplo, el conector `notion` publica `notion__search` y `notion__create_page`. El esquema de entrada es el del servidor remoto, sin transformarlo, y las llamadas exigen el ámbito `write` de la credencial del hilo. Los resultados de las herramientas se devuelven tal cual: el agente ya trata el contenido externo como no fiable.

### Ámbito

Cada conector declara dónde está disponible:

| Ámbito | Cuándo aparece |
|---|---|
| `chat` | Hilos personales, sin proyecto |
| `code` | Hilos con proyecto y su repositorio |
| `both` | En todos los hilos |

La resolución es provisional y vive en un `ScopeResolver` desacoplado (ADR-055): un hilo con proyecto resuelve a `code`, uno sin proyecto a `chat` y un cliente externo sin hilo recibe `both`. Un conector `both` aparece en cualquier hilo y un hilo `both` acepta cualquier conector. #438 sustituirá solo el resolver, sin tocar el catálogo, la autenticación ni la pasarela.

### Autenticación

Si el nodo dispone de un documento público de identidad de cliente (CIMD), configura su URL HTTPS en `DORY_MCP_CLIENT_METADATA_URL`. Dory usa esa identidad cuando el proveedor anuncia compatibilidad y todavía no hay un cliente configurado o registrado. Si no se cumplen esas condiciones, conserva el cliente existente o intenta el registro dinámico. Un rechazo de registro puede exigir la aprobación del proveedor.

- **OAuth 2.1 estándar** (`oauth`): descubrimiento de los metadatos del servidor de recursos (RFC 9728) y del servidor de autorización (RFC 8414), registro dinámico del cliente (DCR, RFC 7591) y PKCE S256 con `state` de un solo uso. Al pulsar **Conectar**, Dory devuelve la URL de autorización y el servidor de autorización vuelve a `http://127.0.0.1:<puerto>/api/connectors/oauth/callback`, un callback loopback en el nodo. La página de vuelta cierra la ventana y avisa a la web.
- **BYO Credentials** (`byo_oauth`): para Google y otros servicios self-hosted, el usuario aporta su propio `Client ID` y `Client Secret` de Google Cloud. Dory no depende de una aplicación OAuth central. El servidor de autorización es `accounts.google.com` y la URL MCP remota del preset se puede editar.
- **Bearer** (`bearer`): un token estático introducido por el usuario.
- **Sin autenticación** (`none`): servidores MCP públicos.

Los tokens se refrescan automáticamente poco antes de caducar; si el refresco falla con `invalid_grant`, el conector pasa a **Requiere login** y hay que reconectarlo.

### Seguridad y malla

- El catálogo replicado guarda solo la definición pública del conector: nombre, URL, ámbito, tipo de autenticación y la parte pública de OAuth. Nunca viaja un secreto por el registro de operaciones.
- Los `Client ID`/`Client Secret` BYO, los tokens y el cliente registrado se guardan cifrados con AES-256-GCM en la tabla local `connector_credentials` del nodo que autorizó (`owner_node`). La clave de 32 bytes vive en `<datos>/connectors.key` con permisos `0600` y no se replica. El `connector_id` actúa como dato asociado del cifrado, así que un secreto no se puede reutilizar para otro conector.
- La API nunca devuelve un secreto: solo si hay uno (`has_client_secret`), si el conector está conectado y cuándo caduca el token.
- Un nodo que no es el dueño reenvía las llamadas a los nodos emparejados por la malla mTLS, en `/peer/v2/connectors/{id}/tools` y `/peer/v2/connectors/{id}/call`. El nodo dueño custodia las credenciales y habla con el servidor remoto.
- Un conector solo funciona mientras el nodo dueño está encendido y alcanzable. Si se borra `connectors.key`, hay que volver a autorizar el conector.

La gestión desde la interfaz y las credenciales propias de Google se explican en [Configuración](configuracion.md#conectores-mcp).

## Dispositivos Android

Con el ajuste **Los agentes pueden usar dispositivos** activado en el nodo ([Dispositivos Android](dispositivos.md)), el MCP añade estas herramientas. Flujo: `device_ui` para leer la pantalla, actuar y comprobar de nuevo.

| Herramienta | Qué hace |
|---|---|
| `device_list` | Dispositivos conectados y emuladores (AVD) disponibles |
| `device_open` / `device_close` | Muestra un dispositivo (o arranca un AVD) en el panel del hilo, en el lateral o flotante; lo cierra o apaga un emulador |
| `device_screenshot` | Captura PNG reducida a 900 px como imagen |
| `device_ui` | Elementos de la pantalla con texto, id, descripción, límites y centro |
| `device_tap` | Toca un elemento de la última lectura (índice, texto o id) o unas coordenadas |
| `device_swipe` | Desliza entre dos puntos |
| `device_type` | Escribe en el campo enfocado |
| `device_key` | Pulsa atrás, inicio, recientes, enter… |
| `device_launch` | Abre una app por su nombre («WhatsApp», «Ajustes») o por paquete; si hay varias candidatas, las lista |
| `device_open_url` | Abre un enlace o *deep link* |
| `device_apps` | Apps con icono de lanzador (paquete, actividad y nombre legible), con filtro; con `all`, todos los paquetes |
| `device_scroll` | Desplaza el contenido arriba, abajo, izquierda o derecha, sin coordenadas |
| `device_long_press` | Mantiene pulsado un elemento o un punto |
| `device_tap_text` | Lee la pantalla y toca el elemento con ese texto en una sola llamada |
| `device_find` / `device_wait_for` | Comprueba, o espera hasta 30 s, a que un texto aparezca en pantalla, sin imágenes |
| `device_state` | Estado en texto: app en primer plano, pantalla, batería, modo oscuro, orientación, Wi-Fi y datos |
| `device_notifications` | Notificaciones activas con app, título y texto |
| `device_screen` | Enciende o apaga la pantalla, o pasa un bloqueo sin PIN |
| `device_setting` | Cambia modo oscuro, tamaño de texto, orientación, Wi-Fi, datos, permisos o ubicación (emulador) y devuelve el valor leído |

## Diagnóstico de Dory

Al pedir un diagnóstico, `dory_diagnostics` devuelve versión y sistema del nodo, hilos activos y sus agentes, modelos, colas, puertos del hilo y los últimos 20 fallos registrados por el nodo. Al enviar el mensaje, la ventana aporta hasta diez errores de JavaScript o promesas rechazadas desde la última carga, con hora y posición del código cuando están disponibles. El informe excluye mensajes, trazas, argumentos de procesos y direcciones web.

Si pides una captura, `dory_screenshot` devuelve al agente un PNG de la ventana real que envió el turno. Puede incluir cualquier información visible. Android 8 o posterior y Dory Desktop usan captura nativa. En la web, elige la misma pestaña cuando el navegador lo pida. Abre Dory mediante HTTPS o desde `localhost` en un navegador de escritorio con Capture Handle, como Chrome o Edge. Safari y Firefox no incluyen esta función. La petición caduca en 45 segundos y no pasa a otra ventana al cerrar o recargar la original. La asociación con la ventana solo se conserva en memoria.

## Navegador del hilo

Cada hilo tiene un navegador propio en su nodo. Las herramientas solo funcionan dentro de un hilo y se ejecutan en el nodo que lo ejecuta, aunque nadie tenga el hilo abierto y aunque el nodo no tenga interfaz.

| Herramienta | Qué hace |
|---|---|
| `browser_open` | Abre una URL en la pestaña activa o en una nueva (`new_tab`). Con `hidden: true` no cambia la presentación del cliente y usa el motor interno (`target: internal`). Acepta `target` (`auto`, `native` o `internal`) y, para páginas internas, `width` y `height` (1920×1080 por defecto) |
| `browser_show` | Muestra la pestaña activa o la indicada por `tab_id` sin volver a navegar |
| `browser_tabs` | Lista las pestañas y cuál está activa |
| `browser_activate`, `browser_close` | Trae al frente o cierra una pestaña |
| `browser_navigate` | Va a una URL, o `back`, `forward` o `reload` |
| `browser_screenshot` | Devuelve una imagen PNG de la vista o de la página entera (`full_page`). Con `show: true` guarda la captura como adjunto visible y descargable en el hilo. Acepta `target` y `width`/`height` para capturar una página interna |
| `browser_read` | Devuelve URL, título, texto visible y los elementos interactivos con las coordenadas de su centro |
| `browser_console` | Devuelve mensajes de consola, excepciones y fallos de red (`level`: nivel mínimo `debug`, `log`, `info`, `warning` o `error`, que incluye excepciones y red; `since_seconds`; `grep` con expresión regular de Go; `limit`, 50 por defecto), filtrados antes de limitar, con hora, nivel y texto. Los valores de la consulta, credenciales y fragmentos no aparecen en las URLs de red |
| `browser_click`, `browser_type`, `browser_key`, `browser_scroll` | Actúan por coordenadas o por selector CSS |
| `browser_hover` | Lleva el puntero desde donde está hasta `x`,`y` o el elemento que coincide con `selector`, para abrir menús y ayudas |
| `browser_act` | Usa la página como una persona, con el ratón (`mouse`) y el teclado (`keyboard`) a la vez: dos listas de hasta 50 pasos que corren en paralelo en una sola llamada. Un paso de ratón va a `x`,`y` o `selector`, o se queda donde está, y acepta `duration_ms`, `click` (con `button` y `double`), `press` y `release` para arrastrar, y `scroll_x`/`scroll_y`. Uno de teclado escribe `text` tecla a tecla (`key_ms`, 45 por defecto) o pulsa `key`; con `down` y `up` mantiene una tecla, que también afecta al ratón. Todos aceptan `at_ms` (no empezar antes de ese momento), `after` (empezar tras ese paso de la otra lista), `wait_for` y `pause_ms`. `wait_for` espera, sin soltar, a que `selector` o `text` se vean (o no, con `gone`), a un evento del DOM (`event`) ocurrido desde que empezó el paso o a que una `expression` de JavaScript sea verdadera (solo en páginas internas), con `timeout_ms` de 10000 por defecto y 30000 como máximo. Devuelve cuándo acabó cada paso y cuánto esperó. Si un paso falla, se paran las dos listas, se cancela el arrastre nativo y se suelta todo |
| `browser_drag` | Arrastra con el botón izquierdo de `from_x`/`from_y` o `from` a `to_x`/`to_y` o `to` con el mismo movimiento continuo, y suelta siempre aunque falle a mitad |
| `browser_select` | Elige una opción de un `<select>` por `value` o `label` y lanza `input` y `change` con burbujeo mediante el setter nativo; si no existe la opción, el error enumera hasta 20 opciones |
| `browser_wait` | Solo lectura: espera cada 100 ms hasta `timeout_ms` (10000 por defecto, máximo 30000) a que `selector` sea visible, aparezca `text` en la página o dentro del elemento, o desaparezca con `gone`. Tolera que la página navegue |
| `browser_upload` | Solo en páginas internas: asigna `paths` al `<input type=file>` indicado por `selector`; son rutas absolutas a archivos regulares existentes dentro de la carpeta del hilo tras resolver enlaces simbólicos |
| `browser_eval` | Solo en páginas internas: evalúa `expression` con `Runtime.evaluate`, espera promesas y devuelve el resultado JSON hasta 20000 caracteres con `truncated: true` si se corta; las excepciones de la página son un error |
| `browser_resize` | Cambia el tema (`theme`: `light`, `dark` o `system`, mediante `prefers-color-scheme` en cualquier motor) o el tamaño de la página. En una página interna fija el viewport (ancho y alto de 200 a 4000; el ancho 0 se rechaza; si falta una dimensión se conserva la actual). En una pestaña compartida con espectadores o en vista nativa fija el ancho del contenido del panel (0 vuelve a llenar el panel y el alto se ignora). `width` y `height` son opcionales: sin ellos no se cambia el tamaño; sin tamaño ni tema da error. Devuelve `ok`, `applied` (`panel` o `page`) si hubo tamaño y `theme` si hubo tema. Con `touch: true` (solo páginas internas) la página pasa a ser táctil y con `touch: false` vuelve al ratón. Dory sigue `prefers-color-scheme` solo si su propio tema está en «sistema», el valor inicial de una instancia nueva |
| `browser_record_start` | Solo en páginas internas: empieza a grabar la página en WebM con el cursor del agente y un círculo en cada clic. Acepta `max_seconds` (60 por defecto, máximo 120); una grabación por página y se corta sola al llegar al límite de tiempo o a 24 MB. Acepta `target` |
| `browser_record_stop` | Detiene la grabación y guarda el vídeo como adjunto `grabacion.webm` del hilo. Acepta `title` y `show` (verdadero por defecto): con `show` el vídeo se ve en el chat con `video_render`, y con `show: false` solo lo guarda; devuelve `status`, `path`, `seconds`, `bytes` y `truncated` si se cortó sola. Acepta `target` |

El ratón del agente se mueve de verdad: al pasar de un punto a otro, en cualquier herramienta, la página recibe un evento de ratón cada 16 ms aproximadamente y se activan los hovers de todo lo que cruza. La posición se conserva entre llamadas. En las páginas del nodo, el arrastre nativo dibuja en la página la imagen de lo que se arrastra, porque el navegador la pinta fuera y no saldría en las grabaciones. El Chromium del nodo se declara con ratón (`hover: hover`, `pointer: fine`) a cualquier ancho; si no, las páginas desactivarían sus estilos de hover.

Con `browser_resize` y `touch: true`, una página interna se comporta como la de un móvil: `hover: none`, `pointer: coarse` y toques reales en lugar de ratón. `browser_click` toca, `browser_drag` arrastra con el dedo, `browser_scroll` desliza (desde el centro, sin usar `x`,`y`) y `browser_hover` da error. En `browser_act`, `press` con `pause_ms` es un toque largo y soltar al llegar a otro punto es un deslizamiento con inercia. En las grabaciones se ve un círculo mientras el dedo toca la pantalla. No se puede cambiar durante una grabación. Con un selector, la página solo se desplaza si el elemento está fuera de la vista o tapado, y el ratón lo sigue si se mueve durante el camino.

El parámetro opcional `target` elige el motor sin cambiar la pestaña activa del usuario. `auto` decide entre la vista nativa y el Chromium del nodo según lo que esté visible; `native` pide la vista nativa del escritorio; `internal` usa una página aislada en el Chromium Headless del nodo, que no aparece ni se activa en la lista de pestañas del usuario. Las páginas internas usan un viewport de 1920×1080 por defecto, o el que indiquen `width` y `height` en `browser_open` y `browser_screenshot`. El nodo mantiene hasta 24 páginas vivas en total y hasta 4 por hilo; al superar cada límite cierra primero la más antigua sin espectadores.

Al pedir «muéstramelo», `browser_open` y `browser_show` presentan la página en cada cliente que tenga abierto el hilo. Por debajo de 1024 px flota sobre el chat y a partir de 1024 px se abre en el panel. Para pedir una vista concreta, el agente puede indicar `floating: true` o `floating: false`. Si nadie está conectado, la orden de presentación no se reproduce al volver.

Para hacerlo manualmente en móvil, abre **Panel lateral → + → Navegador → Flotar sobre el chat**. Arrastra las dos líneas de la barra superior para mover la ventana y la esquina inferior derecha para cambiar su tamaño. Para escribir, toca el campo de la página y pulsa **Teclado**. Desliza el dedo sobre la página para desplazarte. **Ampliar** devuelve la vista al panel y **Ocultar** deja de mostrarla sin cerrar la pestaña del servidor.

El nodo busca primero `DORY_CHROMIUM` o un navegador instalado. Si falta, descarga Chrome Headless Shell de Google al primer uso y lo reutiliza desde `browser-bin` en el directorio de datos. El servidor necesita conexión para la primera descarga, bibliotecas del sistema compatibles y un usuario que pueda ejecutar Chromium con su aislamiento activo.

Una pestaña corre en el Chromium sin interfaz del nodo, o en una vista nativa de la app de escritorio mientras el usuario la tiene en la pestaña **Navegador** del panel lateral. Mientras el usuario ha tomado el control, las acciones devuelven un error y la lectura y las capturas siguen funcionando.

### Comprobación manual del navegador híbrido

1. **Panel cerrado.** Sin la pestaña **Navegador** abierta, pide `browser_open` con `target: "internal"` y comprueba con `browser_screenshot` que la página se captura en el nodo sin abrir vistas ni pestañas en el cliente.
2. **Panel abierto con captura interna simultánea.** Abre el panel del hilo, navega en él y pide otra captura con `target: "internal"` sobre otra página: la vista nativa del panel conserva su scroll y su tamaño, y la captura interna no la tapa ni la activa.
3. **Redimensionado.** Cambia el tamaño del panel o de la ventana flotante: la vista nativa sigue el nuevo recuadro, y al aparcarla con **Ocultar** deja de ser visible (no roba el foco ni reabre ventanas) aunque su pestaña siga seleccionada.
4. **1080p y 2K.** Pide una página interna con `width: 1920, height: 1080` y otra con `width: 2560, height: 1440`; confirma que cada captura respeta esas dimensiones y que la lista de pestañas del usuario no cambia.

### Terminales

Cada hilo puede abrir terminales reales (una shell con PTY) en su nodo; aparecen como pestañas **Terminal** del panel lateral. Todas las herramientas reciben `terminal`, que acepta el id o el nombre (se busca primero por id; se recomienda el id) y devuelven siempre `{id, name}`.

| Herramienta | Qué hace |
|---|---|
| `terminal_open` | Abre una terminal (`name` opcional) en el lugar de trabajo del hilo; devuelve `{id, name, cwd}` |
| `terminal_list` | Lista `[{id, name, cwd, running}]` del hilo |
| `terminal_rename` | Cambia el nombre, único dentro del hilo |
| `terminal_read` | Últimas líneas de salida (`lines`), sin códigos ANSI |
| `terminal_write` | Escribe texto sin esperar (`enter` pulsa Enter; `\u0003` es Ctrl+C) |
| `terminal_run` | Escribe un comando y espera a que la salida quede quieta o a `timeout` (segundos); devuelve lo nuevo |
| `terminal_close` | Cierra la terminal y mata su shell |


### Capitanes (solo disponibles en hilos promovidos a capitán)

Los hilos promovidos a capitán usan el perfil `captain`: los arneses se ejecutan sin shell ni edición de archivos y el catálogo MCP expone solo herramientas de coordinación, seguimiento, delegación y estas cuatro herramientas exclusivas:

| Herramienta | Qué hace |
|---|---|
| `captain_message_user` | Publica un mensaje visible en el canal limpio del capitán (con preguntas asíncronas opcionales); falla si llegó un mensaje humano más reciente sin leer |
| `captain_status_update` | Actualiza la línea breve de estado del capitán (visible en la barra lateral y en la cabecera del hilo) |
| `captain_thread` | Gestiona la tripulación: `list` (listar hilos, incluyendo `pending_requests`), `take_over` (asignar un hilo existente) o `give_back` (devolver un hilo a la barra lateral) |
| `captain_answer_request` | Responde una petición pendiente de un hilo de su tripulación cuando el capitán ya conoce la respuesta |
| `captain_instructions_read` | Lee las instrucciones del capitán (`captain_instructions`) y del equipo (`captain_crew_instructions`) |
| `captain_instructions_update` | Actualiza las instrucciones del capitán y/o del equipo (heredadas por toda la tripulación y sus subagentes) |
