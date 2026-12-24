# ADR-068: Sincronización obligatoria con origin al crear worktrees

- Status: accepted
- Date: 2026-12-24

## Context

`FetchOrigin` cortaba a los 5 segundos y `addWorktree` ignoraba el fallo, de modo que un worktree nuevo podía nacer desde referencias locales antiguas sin avisar al usuario. Además, cuando la rama base local y la remota divergían, se partía de la local y faltaban commits remotos.

## Decision

- Con `worktrees.sync_base` activado y un remoto `origin` configurado, crear un worktree nuevo sincroniza antes con `SyncOrigin` (`git fetch --prune --progress origin`), sin límite total de tiempo: solo se cancela si pasan 2 minutos sin salida o si el usuario detiene el turno.
- El `fetch` no consume `PrepareTimeout` (30 min), que sigue aplicando al resto de pasos de preparación.
- Si la base local y `origin/<base>` divergen, el worktree parte de `origin/<base>` sin tocar la rama local y se emite un aviso `branch.not_synced`. Si la rama de trabajo ya existe en local y va por detrás, se avanza en fast-forward; si diverge, se conserva intacta y se avisa.
- Si la sincronización falla o deja de avanzar, no se crea el worktree ni la rama y el agente no empieza. El hilo queda bloqueado con `blocked_reason = "sync_failed"` (código de error `sync_failed`, con el detalle saneado de credenciales) y ofrece **Reintentar** o **Continuar sin sincronizar** (`skip_sync: true`, de un solo uso).
- Si el nodo se reinicia con el hilo bloqueado sin worktree creado, enviar o reintentar falla pidiendo abrir un hilo nuevo; nunca se arranca en el checkout principal como alternativa.

## Consequences

- Ningún worktree nuevo parte de referencias locales antiguas salvo decisión explícita del usuario.
- Una sincronización lenta pero activa no se interrumpe prematuramente.
- `FetchOrigin` conserva su límite de 5 s para sus otros usos (listado de ramas, migración).
