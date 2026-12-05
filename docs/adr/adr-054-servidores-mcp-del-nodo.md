# ADR-054: Servidores MCP propios de un nodo

- Status: accepted
- Date: 2026-12-05

## Contexto

Los hilos reciben el MCP de Dory con una credencial propia ([ADR-025](adr-025-credenciales-mcp-por-hilo.md)). Los agentes también necesitan herramientas MCP externas que se ejecutan por stdio en el nodo, como `zenda mcp`. Sus comandos son rutas locales de esa máquina y no tienen sentido en las demás, así que no se replican.

## Decisión

- El ajuste local `mcp_servers` de los ajustes del nodo guarda una lista de servidores `{name, command, args, env, enabled}`. Vive en `node_kv` junto al resto de ajustes locales ([ADR-033](adr-033-estado-local-en-sqlite.md)) y no viaja por la malla.
- `name` es único, solo admite `[a-z0-9_-]` y no puede ser `dory`. El comando no puede estar vacío. Cambiar la lista exige el permiso `admin`, porque ejecuta comandos locales; el resto de ajustes sigue admitiendo `write`.
- El contrato del arnés ([ADR-037](adr-037-contrato-de-arneses.md)) gana `Turn.ExtraMCP`. `runtime` lo rellena al abrir cada sesión con los servidores activados del nodo.
- Cada adaptador los inyecta en el mismo sitio donde registra el MCP de Dory: `--mcp-config` en Claude Code, `mcp_servers.<name>` en Codex, un servidor `local` de la API de OpenCode y `mcpServers` de `session/new` o `session/load` en ACP ([ADR-042](adr-042-adaptador-acp-generico.md)).
- Los procesos del arnés que se conservan entre turnos incluyen los servidores extra en su clave. Un cambio de ajustes abre un proceso nuevo en el siguiente turno; con sesión guardada se reanuda con el identificador anterior, así que una sesión reanudada recoge los servidores nuevos. Un proceso que sigue vivo sin cambios de ajustes conserva los que ya tenía.

## Consecuencias

- Un servidor mal configurado puede impedir el turno, igual que el MCP de Dory, y el error nombra el arnés y el servidor.
- La web edita la lista nodo a nodo: con «todos» los nodos seleccionados no se edita, porque cada máquina tiene sus rutas.
