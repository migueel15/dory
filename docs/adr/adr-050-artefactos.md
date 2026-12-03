# ADR-050: Artefactos como entidad de Dory

- Status: accepted
- Date: 2026-12-03

## Context

El usuario y los agentes necesitan documentos que no son ficheros de un repositorio ni el plan de una tarea: notas, borradores y, más adelante, HTML, diagramas, pizarras o PDF.

## Decision

- Un artefacto es un objeto de Dory (`artifacts`) replicado por la malla, general (`project_id` nulo) o de un proyecto. Se vincula a uno o varios hilos (`artifact_links`). Lo que debe versionarse con el código sigue siendo un fichero del repositorio.
- El sobre es igual para todos los tipos; `body` guarda el contenido en el formato de su tipo y `metadata` lo propio del tipo. Un registro pequeño de tipos valida el cuerpo. El primer tipo es `document` (Markdown).
- El plan de tareas sigue aparte (ADR-020). Se repite su enfoque: `revision`, edición por fragmento y fusión de tres vías en el editor. Una escritura con una revisión antigua devuelve 409; entre nodos gana la última escritura del documento completo.
- `body` está limitado a 1 MB porque cada guardado viaja entero en el registro de operaciones. Los binarios nunca irán en el registro.
- Archivar es enviar a la papelera: conserva los vínculos y se puede restaurar. La purga definitiva es del mecanismo genérico de mantenimiento.
- Las tablas no tienen claves foráneas. Al abrir el registro, el nodo materializa las operaciones de artefactos que guardó antes de conocer la entidad (ADR-034).

## Consequences

- Un nodo sin actualizar conserva y reenvía las operaciones, pero no muestra artefactos y no compacta más allá de ellas hasta actualizarse.
- Añadir un tipo no cambia el núcleo; sus herramientas y su editor son propios.
