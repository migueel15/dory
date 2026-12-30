<h1 align="center">Dory</h1>

<p align="center">
  <a href="https://github.com/migueel15/dory/releases/latest"><img alt="Estable aún sin publicar" src="https://img.shields.io/badge/estable-sin_publicar-64748b?logo=github"></a>
  <a href="https://github.com/migueel15/dory/releases?q=nightly"><img alt="Última nightly" src="https://img.shields.io/github/v/release/migueel15/dory?include_prereleases&amp;filter=nightly-*&amp;label=nightly&amp;color=6366f1&amp;logo=github"></a>
</p>

<p align="center">
  Dory es una aplicación para trabajar con Claude Code, Codex, OpenCode y Antigravity. Permite abrir varios hilos por proyecto, editar archivos, ejecutar comandos y gestionar tareas vinculadas a GitHub.
</p>

<p align="center">
  <a href="docs/instalacion.md">Instalación</a> · <a href="docs/uso.md">Guía de uso</a> · <a href="docs/configuracion.md">Configuración</a>
</p>

## Instalación

Descarga el binario de tu plataforma desde [GitHub Releases](https://github.com/migueel15/dory/releases). Mientras se publica la primera estable, elige la [nightly](https://github.com/migueel15/dory/releases?q=nightly) más reciente que incluya tu plataforma. La [APK de Android](https://github.com/migueel15/dory/releases?q=android) se publica por separado.

Si quieres modificar el código, también puedes [compilar Dory en local](docs/instalacion.md#compilación-local).

## Hilos

En **Código** eliges el equipo, el proyecto, la rama y el agente. Puedes trabajar en la carpeta actual o crear un *worktree* para mantener los cambios de cada hilo en un directorio independiente. En **Chat** puedes consultar al agente sin darle acceso a archivos ni a la terminal.

![Hilo de código con las llamadas a herramientas desplegadas, la salida de go test y el diff de session-mcp.go](docs/readme/chat.png)

La bandeja de la izquierda muestra qué hilos están trabajando y cuáles esperan una respuesta. Cada hilo de código muestra su rama y, si las tiene, las referencias a la issue y la PR.

- Despliega un turno para consultar las búsquedas, los archivos que leyó o editó el agente y la salida de los comandos.
- Puedes citar un mensaje, adjuntar imágenes, [dictar](docs/dictado.md) o dejar instrucciones en cola mientras el agente trabaja.
- Con **Modo plan** puedes definir una tarea con el agente y revisar la propuesta antes de aprobarla.

## Panel lateral

El botón **+** abre una pestaña junto a la conversación. Puedes mantener varias abiertas y alternar entre ellas.

![Panel lateral con un documento vinculado al hilo, la pestaña Cambios y el menú de pestañas disponibles](docs/readme/panel.png)

| Pestaña | Qué puedes hacer |
| --- | --- |
| Cambios | Revisar el diff de un turno o comparar el directorio de trabajo con la rama base. |
| Archivos | Explorar el proyecto, buscar texto, filtrar los archivos modificados y editar varios a la vez. |
| Terminal | Abrir varias sesiones en el equipo del hilo y volver a ellas después de cerrar el panel. |
| Plan | Editar el plan de la tarea, seguir los cambios del agente y aprobarlo. |
| Artefactos | Crear un documento, vincular uno existente o subir un PDF. |
| Navegador | Abrir una página junto al chat y seguir las acciones del agente. |
| Dispositivo | Ver y controlar un [móvil o emulador Android](docs/dispositivos.md). |

## Tareas

El kanban tiene dos vistas. **Tareas** agrupa los hilos que comparten un objetivo. **Hilos** muestra cada conversación por separado. Las tarjetas cambian de columna según la actividad del agente, las revisiones y el estado de las comprobaciones de GitHub.

![Kanban de Dory con tareas en ejecución, planes pendientes, revisiones y resultados de CI](docs/readme/tasks.png)

Con **Nueva idea** puedes guardar una tarea sin iniciar un hilo. Al abrir la tarjeta puedes editar la descripción, indicar dependencias, consultar el plan y ver el historial de trabajo.

## GitHub

La vista de GitHub reúne las issues y las pull requests de los repositorios vinculados. Puedes filtrar las PRs que esperan tu revisión, tienen conflictos o han fallado en CI. Al abrir una PR puedes consultar los archivos, revisar el diff y dejar comentarios.

Cada issue corresponde a una única tarea. Puedes definir su plan o implementarla directamente. Tras aceptar el plan puedes continuar en el mismo hilo o abrir otro. En cada tarea, la pestaña **PRs** muestra qué cambios corresponden a cada hilo y permite abrir la revisión.

![Tarea vinculada a la issue 589 de Dory con la pull request 590 abierta en la pestaña PRs](docs/readme/pull-request.png)

## Artefactos

Dory guarda los artefactos fuera del repositorio. Pueden ser generales o pertenecer a un proyecto. Puedes vincular el mismo artefacto a varios hilos, buscarlo por título o contenido y consultar sus versiones recientes.

![Biblioteca de artefactos con documentos, pizarras y una aplicación React del proyecto Dory](docs/readme/artifacts.png)

- **Documentos** para editar Markdown con el agente y comparar versiones.
- **Pizarras** para dibujar diagramas y enviar al hilo una selección con un comentario.
- **PDF** para consultar páginas concretas mientras conversas.
- **Apps React** para crear y abrir vistas interactivas dentro de Dory.

## Uso

Selecciona un periodo, un entorno y un proveedor para consultar la actividad. La pestaña **Tokens** separa la entrada, la salida y las lecturas y escrituras de caché.

![Consumo de tokens durante 30 días con gráfico diario, totales por tipo y desglose por modelo](docs/readme/usage.png)

- **Coste** estima el importe equivalente a tarifas de API. La factura de una suscripción puede ser distinta.
- **Desglose** permite filtrar por hilo y consultar cuánto ocupan los mensajes, las instrucciones, el razonamiento y las herramientas. En **Llamadas MCP** puedes ver qué herramientas se usaron.
- **Límites** muestra la cuota disponible y cuándo se renueva, si el proveedor facilita esos datos.

## Proyectos y entornos

Un proyecto puede apuntar a un repositorio, a una subcarpeta o a un directorio sin Git. En **Entornos** puedes consultar los equipos conectados, los agentes instalados, sus versiones y sus sesiones.

Cada equipo ejecuta un nodo de Dory. Los nodos [sincronizan los datos](docs/malla.md) cuando vuelven a conectarse. Para continuar un hilo remoto, el equipo que lo ejecuta debe estar encendido. También puedes [acceder desde el móvil](docs/instalacion.md).

## Configuración de los agentes

| Sección | Función |
| --- | --- |
| Instrucciones | Definir las reglas generales y las específicas para trabajar con código. |
| Memorias | Guardar y consultar decisiones y contexto compartido entre hilos. |
| Skills | Editar procedimientos y elegir en qué equipos y agentes se instalan. |
| Conectores | Configurar servicios externos y comprobar la conexión. |

En **Ajustes** puedes cambiar los proveedores, la apariencia, los avisos y los atajos. Por defecto, `Ctrl+N` abre un hilo, `Ctrl+K` abre la paleta de comandos y `Ctrl+Mayús+P` activa la planificación.

[Relay y automatizaciones](docs/automatizaciones.md) · [Herramientas MCP](docs/mcp.md) · [Arquitectura](docs/arquitectura.md) · [Decisiones de diseño](docs/adr/README.md)

*Las capturas usan datos de ejemplo. El diff pertenece a la [PR #590](https://github.com/migueel15/dory/pull/590). La conversación, la salida de los comandos, los estados y las cifras de uso son simulados.*
