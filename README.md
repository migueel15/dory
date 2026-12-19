<h1 align="center">Dory</h1>

<p align="center">
  <strong>De la issue al diff, en un mismo hilo.</strong><br>
  Trabaja en tu repositorio con Claude Code, Codex, OpenCode y Antigravity.
</p>

<p align="center">
  <a href="docs/instalacion.md">Instalar Dory</a> ·
  <a href="docs/uso.md">Guía de uso</a> ·
  <a href="docs/mcp.md">Herramientas MCP</a>
</p>

![Hilo de Dory en modo oscuro con búsquedas, edición de Go, salida de go test y el diff de checkMCP en paralelo](docs/readme/chat.png)

**¿Qué cambió y por qué?** En la [issue #589](https://github.com/migueel15/dory/issues/589), Dory podía intentar conectarse antes de que MCP estuviera listo. Despliega las llamadas a herramientas para ver qué leyó el agente, qué editó y qué comando ejecutó. Abre el diff al lado para revisar la solución.

## Del hilo a la revisión

Cada hilo de código puede trabajar en su propia rama y worktree. La tarea reúne el plan, los hilos y las pull requests vinculadas. Desde aquí puedes abrir la [PR #590](https://github.com/migueel15/dory/pull/590) y revisar los reintentos de conexión.

![Detalle de la tarea con la issue #589, el repositorio migueel15/dory y la PR #590 en la pestaña de pull requests](docs/readme/pull-request.png)

## Varios cambios en paralelo

Mientras un agente prepara un worktree, otro puede estar esperando que apruebes su plan. El kanban te muestra dónde intervenir, qué comprobaciones siguen en curso y qué PRs están listas para integrar.

![Kanban de Dory con tareas en curso, issues, pull requests, progreso de CI y acciones de integración](docs/readme/tasks.png)

*Las capturas recrean tareas de Dory. El diff es un fragmento real de la PR #590. La conversación, la salida de los comandos y los estados son ilustrativos.*

## Documentación

- **Entorno** · [Instalación y móvil](docs/instalacion.md) · [Configuración](docs/configuracion.md) · [Sincronización entre equipos](docs/malla.md)
- **Herramientas** · [Uso](docs/uso.md) · [MCP](docs/mcp.md) · [Dictado](docs/dictado.md) · [Dispositivos Android](docs/dispositivos.md)
- **Desarrollo** · [Arquitectura](docs/arquitectura.md) · [Decisiones de diseño](docs/adr/README.md)
