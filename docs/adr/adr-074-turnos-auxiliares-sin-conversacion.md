# ADR-074: Turnos auxiliares sin conversación guardada

- Status: accepted
- Date: 2026-12-29

## Contexto

Dory pide a un modelo el título de un hilo o de una idea y el nombre de una rama con `runtime.OneShot`. Es una conversación temporal a la que nadie puede volver, pero cada arnés la guardaba en su historial y Dory la ofrecía para importar.

## Decisión

Un turno `Lightweight` no deja conversación guardada en los arneses integrados:

- **Claude Code**: `--no-session-persistence`.
- **Codex**: `ephemeral` en `thread/start`.
- **OpenCode**: `POST /api/experimental/generate/text`, que responde sin sesión. Es una ruta experimental: si no existe, Dory abre una sesión normal y la borra al terminar.
- **Antigravity**: no ofrece ninguna opción (comprobado con agy 1.6.5: `-p` también guarda y ACP no anuncia `session/delete`). Dory ejecuta `agy conversations clean` al terminar y borra `brain/<id>`, donde queda una transcripción.

Si Dory se detiene a mitad de un turno de Antigravity, un barrido al arrancar y cada hora borra lo que quedó. Reconoce esas conversaciones por la carpeta que registra `agy` (`dory-oneshot-*`), nunca por el texto de los mensajes, y deja las modificadas en los últimos 10 minutos.

La lista de importar omite las sesiones abiertas en esas carpetas.

## Consecuencias

- La página Uso lee las conversaciones guardadas, así que el gasto de estos turnos no aparece. Se acepta.
- Un arnés nuevo debe cumplir lo mismo con `Turn.Lightweight`. Los agentes declarados con `[[acp]]` quedan fuera: ACP no tiene una forma común de no guardar.
