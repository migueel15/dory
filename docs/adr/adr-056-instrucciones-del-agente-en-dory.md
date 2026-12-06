# ADR-056: Instrucciones del agente en Dory

- Status: accepted
- Date: 2026-12-06

## Context

Las instrucciones globales de los agentes vivían fuera de Dory: `~/.claude/CLAUDE.md` y `~/.codex/AGENTS.md` solían ser enlaces a un repositorio externo, y cada arnés leía su propio archivo con reglas distintas. Editar esas reglas exigía tocar el sistema de archivos de cada nodo, no se replicaba entre nodos y el Modo Chat heredaba jerga de tareas y proyectos que no le correspondía.

Las skills ya resolvían un problema parecido: un catálogo replicado en la malla y un reconciliador por nodo que instala archivos gestionados en cada arnés, con detección de conflictos y sin pisar nunca lo que no escribió. Las instrucciones pueden seguir el mismo modelo, separando además las reglas generales de las específicas de código.

## Decision

- **Dos documentos replicados.** `internal/agentinstructions` guarda `general` (todos los modos) y `code` (solo hilos de código) en la tabla `agent_instructions`, con `body_md`, `version`, `created_at` y `updated_at`. Los cambios pasan por el oplog como cualquier entidad y llegan al resto de nodos. Un nodo nuevo empieza con ambos documentos vacíos: el contenido del usuario es su dato, nunca contenido incluido en el binario.
- **Concurrencia optimista.** `Save` recibe la versión leída. Si no coincide, responde `revision_conflict`, que la API traduce a `409`, para que dos editores no se pisen.
- **Un archivo gestionado por arnés.** El reconciliador de cada nodo escribe un solo archivo con una cabecera `<!-- Managed by Dory; edit it in Dory > Instrucciones -->`, las Generales y las de Código:
  - Claude Code: `<cuenta>/CLAUDE.md`
  - Codex: `<cuenta>/AGENTS.md`
  - OpenCode: `~/.config/opencode/AGENTS.md`
  - Antigravity: `~/.gemini/GEMINI.md`

  Las rutas las declara cada driver con la interfaz opcional `harness.InstructionsTarget`. El reconciliador se ejecuta al arrancar, cuando cambian los documentos y cuando cambian los proveedores detectados.
- **Conflictos como las skills.** Un manifiesto local guarda el hash de cada archivo escrito. `link` es un enlace ajeno, `foreign` un archivo que Dory nunca escribió y `edited` uno que Dory escribió y alguien cambió. Nunca se escribe a través de un enlace: siempre se comprueba con `os.Lstat` y, al restaurar, se elimina el enlace o se aparta el archivo a una copia de seguridad antes de escribir la versión de Dory. `adopt` lee el contenido del nodo en el documento elegido (`general` o `code`) y después instala la copia de Dory. Un archivo ajeno no se toca sin una restauración explícita.
- **Sin documentos no hay instalación.** Si Generales y Código están vacíos, el reconciliador no crea archivos y deja intactos los ajenos; solo retira los que Dory escribió y siguen con el hash que dejó.
- **API y MCP.** La interfaz usa `GET /api/instructions`, `PUT /api/instructions/{doc}`, `GET /api/nodes/{node}/instructions/states` y `POST /api/nodes/{node}/instructions/resolve`. Los agentes usan `instructions_read`, `instructions_write` e `instructions_edit` (reemplazos exactos aplicados de forma atómica) en el grupo `skills`.
- **Modo Chat.** El runtime lee las Generales a través de `Manager.SetGeneralInstructions`, que consulta la tienda en cada turno; así una edición llega al siguiente turno sin reiniciar el nodo. El Modo Chat no carga los archivos globales de los proveedores y recibe solo esas Generales junto con su guía propia.

## Consequences

- Editar las instrucciones en Dory actualiza los cuatro arneses de cada nodo, y los nodos se sincronizan por la malla.
- Los archivos que el usuario tenía fuera de Dory aparecen como conflicto y se resuelven con `adopt` o `restore`; Dory nunca los pisa en silencio ni sigue un enlace ajeno.
- La cabecera y el manifiesto hacen visible qué archivos gestiona Dory y permiten distinguir una edición manual de un archivo ajeno.
- Las rutas de OpenCode y Antigravity se fijan a sus carpetas de configuración globales; si una versión futura las cambia, basta ajustar el `instructions.go` del driver.
- Las instrucciones personales del usuario no viajan en el binario: una instalación nueva no impone reglas propias de nadie.
