# ADR-050: Papelera y purga replicada con marcas de borrado

- Status: accepted
- Date: 2026-12-03
- Extends: ADR-041

## Context

Archivar solo ponía `archived_at`: nada se borraba y la base de datos no encogía. Un `DELETE` local no sirve en la malla, porque otro par vuelve a enviar la fila.

## Decision

- Archivar es enviar a la papelera. Proyectos, tareas, planes, memorias, skills propias y avisos se pueden restaurar. Los hilos no aparecen en la papelera y se conservan mientras exista su tarea.
- La vida en la papelera es un ajuste común de la malla (30 días por defecto), contada desde `archived_at`.
- Eliminar escribe una marca replicada (`purges`). Al aplicarla, cada nodo vacía las operaciones del elemento (conservan su secuencia, como entidad `purged`), borra sus instantáneas y su fila, y guarda la marca aunque no tuviera la fila. Solo una creación posterior a la marca vuelve a crear el mismo id.
- Eliminar una tarea, a mano o por caducidad, elimina también sus hilos, archivados o no, con sus subagentes y laterales (actualizado el 2026-12-24). La caducidad espera mientras un hilo de la tarea siga sin archivar, o se haya archivado o usado dentro del plazo; la eliminación manual no espera. La marca de esos hilos lleva el motivo `task`, con el que cada nodo borra también sus worktrees sin cambios pendientes.
- Las referencias opcionales a un elemento eliminado quedan vacías. Las filas que no pueden existir sin él desaparecen.
- Una marca se borra, ya compactada, cuando todos los pares activos (ADR-041) declaran `purges` en `/peer/v2/info` y la han recibido. Cada nodo guarda el reloj de la última marca borrada: descarta las ediciones anteriores a él sobre filas que desconoce, y al arrancar desde instantáneas borra las filas que el emisor cubre y ya no incluye. Las creaciones sin enviar se conservan.
- Mientras un par activo no admita marcas, la retención automática no elimina nada. La eliminación manual sigue disponible y sus marcas esperan.
- Un nodo que se actualiza aplica las marcas que guardó sin entenderlas.

## Consequences

- Lo eliminado no se puede recuperar.
- Un par ausente más de 30 días no bloquea la limpieza.
- `VACUUM` obliga a reconstruir los índices de texto.
