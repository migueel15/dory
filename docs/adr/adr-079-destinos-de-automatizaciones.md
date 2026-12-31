# ADR-079: Destinos persistentes de las automatizaciones

- Status: accepted
- Date: 2026-12-31
- Extends: ADR-050, ADR-070

## Contexto

El historial de ejecuciones es local, caduca a los 30 días y solo guarda el último destino por ejecución. Dos acciones podían terminar escribiendo en la misma conversación. En la malla, la ausencia de una fila puede deberse a que aún no se ha replicado.

## Decisión

Cada acción conserva su identidad y, si reutiliza una conversación, su destino en la regla replicada. Solo el motor asigna ese destino. Se exige confirmación de borrado antes de eliminar una regla o sustituir un hilo ausente. El ajuste replicado de grupos conserva los datos de presentación de los grupos eliminados que siguen referenciados, sin sus miembros.

## Consecuencias

Las ejecuciones locales guardan la versión de las acciones para cancelar las que ya no corresponden a la configuración. Cambiar de proyecto, modelo, razonamiento, permisos, modo o worktree inicia otra conversación. Cambiar de grupo conserva la conversación y actualiza su pertenencia al volver a usarla.

Se deben actualizar los nodos que editan reglas o grupos para que conserven estos datos. Una versión anterior puede descartarlos al escribir. La migración solo vincula automáticamente conversaciones anteriores si el historial disponible permite atribuir su creación a la acción.
