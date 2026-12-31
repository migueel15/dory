# ADR-080: Permisos de los agentes en Automatizaciones

- Status: proposed
- Date: 2026-12-31
- Extends: ADR-025, ADR-070, ADR-079

## Contexto

Una regla creada por un subagente en otro nodo podía quedar fuera del alcance del hilo que le había delegado el trabajo. El hilo de creación, el de la suscripción y los destinos de las acciones pueden ser distintos.

## Decisión

El servidor consulta en cada petición el hilo abierto identificado por la credencial de Dory. Solo el valor explícito `full-access` permite gestionar todas las reglas de la malla. Un chat lateral requiere además que su anfitrión conserve ese permiso. El proveedor, el modo chat o código y el parentesco de un subagente no conceden permisos.

La credencial de hilo permite acceder por HTTP a `/api/automations` y sus operaciones únicamente con acceso completo. El resto de la API sigue fuera de su alcance. MCP conserva el acceso limitado de los hilos restringidos. Ambos caminos utilizan el servicio de Automatizaciones y las mismas comprobaciones de destinos.

## Consecuencias

Los agentes con acceso completo pueden actuar sobre reglas del usuario y de otros hilos. Cada alta guarda `created_by=agent` y el hilo autenticado en `created_in`. Las ediciones conservan ambos campos. La suscripción sigue vinculada al mismo hilo y el historial sigue en el evaluador. No hay migración de reglas ni cambios en la configuración del relay.
