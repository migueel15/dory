# Configuración

Si `DORY_CONFIG` contiene una ruta, Dory lee ese archivo. En caso contrario, busca `config.toml` en la ubicación predeterminada del sistema.

| Sistema | Archivo |
|---|---|
| macOS | `~/Library/Application Support/dory/config.toml` |
| Linux | `$XDG_CONFIG_HOME/dory/config.toml` o `~/.config/dory/config.toml` si la variable está vacía o sin definir |
| Windows | `%AppData%\dory\config.toml` |

Las variables de entorno de la tabla siguiente tienen prioridad sobre los valores del archivo. Consulta también `config.example.toml`.

| Clave | Variable | Por defecto | Qué es |
|---|---|---|---|
| `listen` | `DORY_LISTEN` | `127.0.0.1:7700` | Dirección de la API, la interfaz y el MCP |
| `data_dir` | `DORY_DATA_DIR` | `~/.dory/data` | Base SQLite, clave del nodo, adjuntos y worktrees |
| `node_name` | `DORY_NODE_NAME` | nombre del equipo | Nombre del nodo en la malla |
| `mesh_port` | `DORY_MESH_PORT` | `7710` | Puerto entre nodos; `0` apaga la malla |
| `cookie_secure` | `DORY_COOKIE_SECURE` | `false` | Cookie solo por HTTPS; actívala detrás de un proxy TLS |
| `public_origin` | `DORY_PUBLIC_ORIGIN` | vacío | Origen HTTPS público detrás de un proxy |
| `session_ttl` | `DORY_SESSION_TTL` | `168h` | Duración de la sesión web |

Ajustes de limpieza del nodo, en las tablas `[tasks]` y `[threads]`. También se cambian en **Ajustes → Tareas**; los valores guardados allí son locales al nodo y tienen prioridad sobre los de `config.toml`.

| Clave | Por defecto | Qué es |
|---|---|---|
| `tasks.archive_threads_on_finish` | `false` | Archiva un hilo local inactivo cuando todas las PRs de su ciclo han terminado y al menos una se ha fusionado. Espera si hay estados desconocidos, un agente o servicios activos. Un mensaje posterior a la última finalización conserva el hilo |
| `threads.remove_worktree_on_archive` | `true` | Al archivar un hilo se borra su worktree si está limpio y ningún otro hilo lo usa. Con cambios sin commitear se conserva: la lista de hilos avisa y ofrece **Eliminar worktree**, que lo borra a la fuerza |
| `github.watch_pulls_on_link` | `false` | Activa la vigilancia de la PR (CI, revisiones, comentarios, cambios, merge y cierre) al vincularla con `link_pull`. También se cambia en **Ajustes → GitHub** |

En **Ajustes → Tareas e hilos**, «Cerrar los servicios de los hilos al reiniciar Dory» está desactivado por defecto. Si se activa, el nodo termina los procesos marcados de sus hilos al recibir la señal de parada. Al archivar un hilo también se detienen sus procesos marcados. El seguimiento de servicios usa `/proc` en Linux; en los demás sistemas no se muestran servicios. En systemd se necesita un gestor de usuario disponible para iniciar el proveedor en un scope separado.

En **Ajustes → Proyectos**, **Carpeta de proyectos** (`projects.root`) define la carpeta base por nodo donde se clonan proyectos nuevos cuando no se indica una ruta explícita (por ejemplo, desde `create_project` en el MCP). Su valor por defecto es `~/repos` y admite `~` respecto al home del nodo destino.

### Worktrees

En **Ajustes → Worktrees** se configuran los worktrees nuevos de este nodo. Los valores se guardan en el nodo, en su grupo `worktrees`.

| Clave | Por defecto | Qué es |
|---|---|---|
| `worktrees.location` | vacío (`data_dir/worktrees`) | Carpeta donde se crean los worktrees nuevos (`<ubicación>/<proyecto>/<hilo>`); admite `~`. Vacío usa la carpeta de datos del nodo |
| `worktrees.sync_base` | `true` | Sincroniza con `origin` antes de crear el worktree esperando hasta terminar (cancela tras 2 min sin salida). Si falla, el agente no empieza y ofrece reintentar o continuar sin sincronizar. Desactivado parte de la base local tal cual |
| `worktrees.branch_mode` | `conventional` | Cómo se nombran las ramas nuevas: `simple`, `conventional` o `custom` |
| `worktrees.branch_naming` | vacío | Instrucción libre para el modelo cuando `branch_mode` es `custom` |
| `worktrees.remove_on_archive` | `true` | Al archivar un hilo se borra su worktree si está limpio y ningún otro hilo lo usa |
| `worktrees.remove_on_merge` | `true` | Al finalizar el ciclo de PRs de cada hilo se retira su worktree si está limpio y ningún otro hilo activo lo usa. El mantenimiento se ejecuta al arrancar y cada dos minutos |
| `worktrees.include_ignored` | `true` | Copia en cada worktree nuevo los archivos ignorados por git que coinciden con `.worktreeinclude` |

Con `worktrees.include_ignored` activado, un `.worktreeinclude` en la raíz del repositorio indica qué archivos ignorados se copian al crear cada worktree, con la misma sintaxis que `.gitignore`:

```gitignore
.env
.env.local
certs/
```

Solo se copian archivos ignorados por git, y los que ya existen en el worktree no se sobrescriben.

### Arneses ACP propios
Cada `[[acp]]` de `config.toml` declara un arnés que hable ACP (Agent Client Protocol) por stdio, sin tocar código. Aparece como proveedor si su `command` existe en el equipo.

| Clave | Qué es |
|---|---|
| `id` | Identificador del proveedor: minúsculas, números y guiones. No puede ser `claude`, `codex`, `opencode` ni `antigravity` |
| `name` | Nombre visible; por defecto, el `id` |
| `command` | Ejecutable que arranca el servidor ACP |
| `args` | Argumentos del comando (por ejemplo, `["--experimental-acp"]`) |
| `env` | Variables extra, `KEY=VALUE` |
| `catalog` | Si es `true`, consulta al agente sus modelos en una sesión de prueba al detectarlo y los ofrece para elegir modelo |

Un perfil declarado usa el modelo predeterminado del arnés y no tiene cuotas propias; con `catalog = true` muestra los modelos que anuncie el agente. Antigravity es el primer perfil ACP y ya viene integrado.

Otras variables:

- `DORY_GITHUB_TOKEN`: token de GitHub. Tiene prioridad sobre el inicio de sesión desde la interfaz y sobre la sesión de `gh`. El token no sale del nodo.
- `DORY_GITHUB_CLIENT_ID`: sustituye el `client_id` de la OAuth App de Dory, para desarrollo o forks.

### GitHub desde la interfaz

En **Ajustes → GitHub**, o en la vista de GitHub sin sesión, «Iniciar sesión con GitHub» usa el device flow: muestra un código, abre `github.com/login/device` y, al autorizarlo, guarda el token en `github.token` del directorio de datos (permisos `0600`). No se replica a otros nodos.

El token se resuelve en este orden: `DORY_GITHUB_TOKEN`, el guardado desde la interfaz y `gh auth token`. Se vuelve a leer cada 30 s, tras un `401` o mientras no haya token, así que iniciar o cerrar sesión (también con `gh auth login`) no exige reiniciar el nodo.
- `DORY_WHISPER_URL`: servidor de whisper.cpp para el dictado.

### Relay de Cloudflare

Crear el [relay](automatizaciones.md#relay) usa el cliente OAuth de Dory en Cloudflare, cuyo identificador va incluido y no es un secreto. Para usar otro, compila con `-ldflags "-X github.com/migueel15/dory/internal/cloudflare.clientID=<id>"` o indícalo al arrancar:

- `DORY_CLOUDFLARE_CLIENT_ID`: identificador del cliente. Debe ser público con PKCE, usar el retorno `http://127.0.0.1:8977/oauth/callback` y tener los permisos `workers-scripts.admin` y `account-settings.read`.

Mientras un cliente sea privado en Cloudflare, solo pueden autorizarlo los miembros de la cuenta que lo creó.

En una instancia aislada, el relay y GitHub usan el simulador de `scripts/relay-dev` con `DORY_RELAY_SIM_URL` y `DORY_GITHUB_SIM_URL`. Nunca hablan con Cloudflare.

### Conectores MCP

La página **Conectores** (`/connectors`) registra los servidores MCP locales y remotos que Dory expone a todos los arneses por su MCP central ([MCP → Conectores](mcp.md#conectores-mcp)). La página reúne en una sola vista **Tus conectores**, **Añadir**, **Detectados en tus agentes** y **Catálogo**. El buscador superior filtra las tres listas a la vez y los accesos de su lado saltan a cada sección. Cada conector muestra el estado (**Conectado**, **Requiere login**, **Error** o **Desactivado**), el número de herramientas, el nodo que lo sirve y un selector de ámbito **Chat**, **Código** o **Ambos**. El filtro **Por revisar** deja solo los que necesitan atención. Desde su menú puedes probar la conexión, desconectar, editar o eliminar.

En **Añadir**, pega una URL, un comando o un JSON y pulsa **Continuar**: Dory reconoce el tipo y abre el formulario ya relleno. También puedes elegir directamente:

- **Servidor por URL**: con **Detectar automáticamente**, Dory prueba el servidor y abre el inicio de sesión OAuth si hace falta. Para un token fijo, elige **Bearer token**.
- **Comando local**: el comando completo, con comillas si algún argumento lleva espacios, y sus variables de entorno.
- **Importar JSON**: pega el contenido, arrastra un archivo o selecciónalo (hasta 1 MB). Acepta `mcpServers` (Claude, Cursor, Antigravity), `servers` (VS Code), `mcp` (OpenCode) o las entradas sueltas. Revisa los servidores y pulsa **Conectar** en cada uno que quieras guardar.

Los servidores stdio usan `command`, una lista opcional de argumentos `args` y un objeto opcional `env` con valores de texto. Autoriza solo órdenes de confianza. El proceso se ejecuta con los permisos de Dory en el nodo indicado y puede reiniciarse al reconectar. El ejecutable debe estar instalado y accesible por ruta o en el PATH de Dory. Para cambiar el comando, elimina el conector y vuelve a añadirlo.

El catálogo incluye servicios integrados —Notion, Linear, Figma, Sentry, Google Calendar, Gmail y Google Drive— y el registro oficial de MCP. Al añadir un servicio integrado con OAuth, Dory abre la autorización en el mismo paso. Los conectores OAuth 2.1 se autorizan una sola vez con **Conectar**: se abre la URL del servidor de autorización y, al volver, Dory guarda los tokens. El callback es loopback, `http://127.0.0.1:<puerto>/api/connectors/oauth/callback`, con el puerto de la API del nodo. En la app de Android, **Conectar** abre la autorización en el navegador del sistema y la app escucha ese callback en el propio móvil y lo reenvía al nodo por la conexión anclada, así que funciona también fuera de casa por Tailscale.

#### Credenciales propias de Google (BYO)

Los conectores de Google no usan una aplicación OAuth de Dory: cada usuario aporta la suya. En Google Cloud Console, crea un proyecto, habilita la API del servicio (Calendar, Gmail o Drive) y configura una pantalla de consentimiento. Crea unas credenciales de tipo **ID de cliente de OAuth** para aplicación web y añade como URI de redirección autorizada la que muestra el asistente, copiada de la tarjeta del conector (`http://127.0.0.1:<puerto>/api/connectors/oauth/callback`). Después pega el **Client ID** y el **Client Secret** en el asistente y pulsa **Conectar**.

Las credenciales se guardan cifradas en el nodo que completa la autorización y no se replican. La API solo devuelve si hay secreto (`has_client_secret`), nunca su valor. Si usas otro puerto o accedes por un origen distinto, el callback debe seguir siendo loopback; el nodo dueño es quien atiende la vuelta y canjea el código.

### Instrucciones del agente

Dory guarda las instrucciones de los agentes en dos documentos replicados por la malla: **Generales** (todos los modos) y **Código** (solo hilos de código). Se editan en **Instrucciones** de la interfaz o con las herramientas MCP `instructions_read`, `instructions_write` e `instructions_edit`. Empiezan vacíos: Dory no incluye instrucciones personales en el binario.

Cada nodo escribe un archivo gestionado por cada proveedor instalado, con una cabecera de Dory, las Generales y las de Código:

| Arnés | Archivo |
|---|---|
| Claude Code | `<cuenta>/CLAUDE.md` |
| Codex | `<cuenta>/AGENTS.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Antigravity | `~/.gemini/GEMINI.md` |

La página muestra el estado de cada archivo. Si encuentra un enlace ajeno, un archivo que Dory nunca escribió o una copia editada a mano, lo marca como conflicto y no lo sobrescribe. **Adoptar** importa el contenido del nodo al documento que se elija y después instala la copia de Dory; **Restaurar** aparta el enlace o el archivo a `<datos>/instruction-backups` y escribe la versión de Dory. Nunca se escribe a través de un enlace. Si los dos documentos están vacíos, no se instala nada y los archivos ajenos quedan intactos.

## Ficheros del nodo

Cada worktree tiene su propia instancia de desarrollo con `scripts/dory-dev` (`scripts/dev.sh` es un atajo de `run`): `run [--seed copy|demo|empty]` la arranca en primer plano (`copy` por defecto en el primer arranque), `seed --copy|--demo|--empty [--projects 5] [--threads 10]` siembra los datos, `status [--wait]` muestra su estado y su URL en JSON, `restart` recompila y reinicia el núcleo, `stop` la detiene, `call` invoca herramientas MCP de la instancia, `logs core|web` lee sus registros y `replay-agent` habla ACP por stdio con escenarios grabados. `clip <vídeo> [--gif]` genera junto al vídeo una versión recortada en MP4, un póster y un GIF opcional. Los datos están en `~/.dory/dev-threads/<id>`, con puertos propios. La página de uso y los límites leen siempre el consumo real de los proveedores, también con datos ficticios. El modo aislado solo se compila con la etiqueta `dorydev` y se activa con `DORY_ISOLATED=1`: no toca los datos, las skills ni las instrucciones del nodo instalado, no se empareja con otros nodos, deja GitHub en solo lectura, no lista las conversaciones externas de los proveedores, no mantiene worktrees ni ramas y usa carpetas propias para `home` y `repos`. Con `DORY_WEB_DIR`, el nodo sirve la web desde esa carpeta en lugar de la embebida y recoge cada compilación nueva sin reiniciarse; las páginas abiertas se recargan solas.

Electron guarda su perfil en `~/.dory/desktop` (y `~/.dory/desktop-dev` en modo desarrollo). Las instalaciones con una base de datos o un perfil anterior siguen usando esas rutas hasta que su copia esté disponible en la nueva ubicación. Una ruta explícita de datos tiene prioridad.

`scripts/dev.sh`, `scripts/dory-dev run` o `scripts/dev-desktop.sh` arrancan la instancia de este worktree; `dev-desktop.sh` abre Electron con `DORY_DESKTOP_URL` apuntando a su URL. Con los valores predeterminados entrarás directamente como **Desarrollo local**, incluso si ya hay cuentas. Esta identidad no crea una sesión y carece de botón de cierre. Para terminar el acceso, detén la instancia con `scripts/dory-dev stop`.

Cualquier proceso local puede administrar ese nodo. Mantén los datos separados de los datos reales y evita publicar los puertos. Si el nodo escucha fuera de loopback, tiene la malla activa o tiene un origen público configurado, se exige la autenticación habitual. El desarrollo móvil iniciado con `scripts/dev-mobile.sh` conserva su carpeta de datos propia y el emparejamiento.

En `data_dir`:
- `dory.db`: datos. La tabla local `node_kv` contiene, entre otros, los ajustes, las cuentas de los proveedores y los manifiestos de las skills y de las instrucciones. Las tablas replicadas solo cambian por el registro de operaciones.
- `instruction-backups/<fecha>/<arnés>`: copia del archivo o enlace que se apartó al resolver un conflicto de instrucciones.
- `attachments/<hilo>`: archivos adjuntos de los mensajes. Se borran al eliminar el hilo.
- `scratch/<hilo>`: carpeta de trabajo de un hilo sin proyecto. Se borra al eliminar el hilo.
- `node.key`: identidad del nodo (permisos 0600).
- `connectors.key`: clave de 32 bytes que cifra las credenciales de los conectores MCP de este nodo (permisos 0600). No se replica: si se pierde, hay que volver a autorizar cada conector.
- `vapid.json`: claves de los avisos push.
- `worktrees/<hilo>`: un worktree por hilo de implementación.

Al arrancar, Dory importa los archivos JSON de estado de versiones anteriores. Añade el sufijo `.migrated` al archivo tras guardar su contenido. Si la clave ya está en la base, conserva el valor de SQLite y deja el archivo como estaba.

## Kanban y ciclos de trabajo

**Tareas** reúne los hilos y cuenta una sola vez cada PR compartida. En el detalle, **Hilos** permite desplegar sus entregas y **PRs** permite filtrar por repositorio, estado e hilo. **Historial** conserva las referencias anteriores a una restauración y las de hilos archivados. En la cabecera del Kanban, **Hilos** muestra las conversaciones activas, incluidas las que aún no tienen tarea. Cada tarjeta abre su conversación.

En la página del proyecto, **Issues en el Kanban** elige qué issues sin tarea de Dory aparecen en **Tareas**. El ajuste es de cada proyecto y se comparte entre tus nodos:

| Opción | Muestra |
|---|---|
| Relacionadas conmigo (por defecto) | Las que has creado o tienes asignadas |
| Mías y sin asignar | Las anteriores y las que no tienen a nadie asignado |
| Todas | Todas las issues abiertas |
| Ninguna | Ninguna |

Las tareas de Dory y las issues adoptadas (con hilo, plan o cambio de estado en Dory) aparecen siempre. La sección de GitHub no aplica este filtro. Si Dory no puede saber tu usuario de GitHub, solo **Ninguna** oculta issues.

Un merge o cierre en Dory programa la evaluación tras 150 ms sin nuevos eventos. GitHub también se sincroniza al iniciar y al detectar cambios. El intervalo habitual de consulta es de 5 o 10 segundos y puede aumentar por límites o errores. Cerrar una tarea, cerrar todas las PRs sin fusionar ninguna o vincular una PR ya finalizada no basta para autoarchivar. Desarchivar inicia un ciclo nuevo sin borrar referencias.
