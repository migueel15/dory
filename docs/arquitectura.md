# Arquitectura

Dory es un binario Go (`cmd/dory`) con una web React embebida (`web/`). Cada nodo es igual a los demás: guarda su estado en SQLite y replica las entidades por la malla. Las decisiones están en [docs/adr](adr/README.md).

## Paquetes

| Paquete | Responsabilidad |
|---|---|
| `internal/schema` | Registro único del esquema replicado. De él salen el hash de `/peer/v2/info` y los tipos TypeScript (`go generate`) |
| `internal/data` | Repositorios tipados de las entidades replicadas (`Create`/`Patch`, concurrencia optimista) |
| `internal/oplog` | Registro de operaciones, fusión por reloj híbrido, instantáneas y compactación (ADR-041) |
| `internal/localdb`, `internal/nodestate` | Base SQLite local, migraciones y estado propio del nodo (ADR-033) |
| `internal/mesh`, `internal/outbox` | Emparejamiento, protocolo v2, sincronización y bandeja de salida (ADR-034) |
| `internal/domain` | Reglas puras sin E/S (`board`) |
| `internal/app` | Servicios de aplicación: tareas, planes, memorias, proyectos, ideas, hilos, sesión (ADR-038, ADR-044) |
| `internal/harness` | Contrato de arneses (`Driver`, `Session`, eventos tipados), registro y pool de procesos (ADR-037). Subpaquetes `claude`, `codex`, `opencode`, `acp` (con `antigravity`) y `kit` |
| `internal/runtime` | `Manager`, un actor por hilo con cola persistida y registro de eventos (ADR-039, ADR-040) |
| `internal/relay`, `internal/cloudflare` | Relay personal: Worker, cifrado, recepción y despliegue con OAuth (ADR-069) |
| `internal/signals` | Eventos de GitHub, CI y webhooks, por relay o por sondeo, con identidad única (ADR-070) |
| `internal/automation` | Reglas, suscripciones de hilos y sus ejecuciones (ADR-070) |
| `internal/workspace` | Git, worktrees y diffs |
| `internal/api` | HTTP: decodifica, llama a `app` o `runtime` y codifica |
| `internal/mcp` | Herramientas MCP sobre los servicios de `app` |
| `internal/apperr`, `internal/i18n` | Errores con código y textos del servidor (ADR-043) |
| Otros | `auth`, `notify`, `github`, `update`, `browser`, `devices`, `dictation`, `htmlrender`, `skills`, `config`, `hlc`, `compress`, `cmdexec`, `shellenv` (completa el PATH del núcleo de macOS al arrancar y al volver a buscar herramientas) |

En la web, `web/src/features/` agrupa el tablero, el chat, el compositor, GitHub, los ajustes y el hilo; `api/` contiene la capa de datos con los tipos generados, `i18n/` los textos y `lib/` utilidades.

## Flujo de un turno

1. La web o el MCP envía un mensaje; `api` o `mcp` llaman a `app`/`runtime`.
2. El `Manager` entrega la orden al actor del hilo. Si hay un turno en marcha, el mensaje queda en la cola persistida.
3. El actor abre una `Session` del arnés y recibe eventos tipados.
4. El `recorder` guarda cada elemento y su evento en la misma transacción (`thread_events` y `thread_messages`) y calcula consumo, diff y rama.
5. Las suscripciones SSE del hilo reciben los eventos; la web los aplica y puede reanudar con `Last-Event-ID`. Si detecta un hueco en un delta, vuelve a consultar el hilo y reconecta para recuperar el texto en curso.
6. Al terminar, el actor decide cola, reconducción y estado. El estado de un hilo es local y se anuncia a los pares sin pasar por el registro replicado (ADR-036).

Las preguntas asíncronas (`ask_user_async` y las propias de Codex) no pasan por las solicitudes pendientes: se guardan en `thread_questions` y el actor del hilo entrega la respuesta dentro del turno, en uno nuevo o por la cola ([ADR-060](adr/adr-060-preguntas-asincronas.md)).

## Datos heredados

`internal/config/config.go` mantiene `~/.local/share/dory` (o `$XDG_DATA_HOME/dory`) como directorio de datos si ya contiene `dory.db`: hay nodos que arrancaron con esa ruta y moverla los dejaría sin su base. Por eso no se elimina. Los mensajes guardados antes de los códigos (`code`) y las llamadas anteriores a `kind` siguen leyéndose (`legacyTool`, `LegacyStep`).

Las migraciones 00027 y 00028 son irreversibles. La primera elimina columnas y operaciones de estado. La segunda habilita instantáneas que pueden sustituir operaciones ya compactadas. Para volver a la versión anterior, se necesita la copia previa a la actualización. La migración 00033 guarda el detalle estructurado de las tarjetas de herramientas antiguas.

## Deuda conocida

- La web usa tipos escritos a mano sin equivalente Go generado (`Mesh`, `Peer`, `NodeInfo`, `NodeStatus`, `Device*`, `PullReview`, `PullAgent`).
- `api.Server` conserva campos de infraestructura y `mcp.Deps` conserva `Store` para las herramientas de hilos, enlaces, dependencias y búsqueda.
- Siguen en español en Go los textos que llegan al agente o tienen efecto funcional (ADR-043).
