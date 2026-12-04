# ADR-052: Historial reciente y limpieza local de artefactos

- Status: accepted
- Date: 2026-12-04

## Context

Cada guardado automático de un artefacto (una pausa de 1,5 s en el editor) guardaba una copia completa y sin comprimir en `artifact_versions`, que nunca se limpiaba. Una pizarra de cientos de KB editada una tarde dejaba miles de copias. Los artefactos archivados no entraban en la papelera genérica (ADR-050-papelera), así que nunca se purgaban, ni sus PDF, versiones o vistas previas. El historial solo sirve de referencia reciente: qué cambió respecto a la versión anterior.

## Decision

- `artifact_versions` sigue siendo local de cada nodo y no viaja por la malla. El contenido actual vive solo en la fila replicada `artifacts`, y la versión de la revisión actual nunca se borra.
- Los guardados seguidos del mismo autor se agrupan: al grabar una revisión se borra la anterior si es del mismo autor, llegó hace menos de 2 minutos y el tramo desde la versión conservada previa dura menos de 15 minutos. La primera versión no se agrupa. Así una sesión larga deja una versión cada 15 minutos como mucho, y el cambio de autor (usuario o agente) siempre deja una.
- Un diff desde una revisión agrupada empieza en la versión conservada más cercana anterior, y `from` indica cuál.
- El cuerpo de cada versión se guarda comprimido con deflate en `body_z`. El mantenimiento comprime las filas anteriores por lotes.
- El mantenimiento horario conserva por artefacto las 50 versiones más recientes de los últimos 30 días, además de la actual, y borra las versiones de artefactos que ya no existen.
- Los artefactos archivados entran en la papelera genérica con sus vínculos como dependientes, y se purgan con su retención. Al purgarse, el nodo borra su historial, su vista previa y los PDF que ya nadie usa.
- Un PDF subido hace menos de 24 horas no se borra aunque nada lo use todavía: el artefacto que lo usa se crea en una segunda petición. Las vistas previas de pizarras que el nodo ya no tiene y los temporales de escrituras interrumpidas también se limpian.
- Dos nodos pueden guardar a la vez la misma revisión y la malla conserva una. Los editores tratan un cuerpo distinto en su misma revisión como un cambio remoto y lo fusionan, y el historial local se corrige con el contenido replicado.

## Consequences

- El historial ya no conserva cada guardado; para recuperar algo más antiguo que el último mes está la versión actual o el repositorio.
- El espacio del historial queda acotado por artefacto, y la vista de mantenimiento muestra lo que ocupan historial, PDF y vistas previas en el nodo.
- Cada guardado sigue viajando entero por el registro de operaciones hasta que se compacta (ADR-041).
