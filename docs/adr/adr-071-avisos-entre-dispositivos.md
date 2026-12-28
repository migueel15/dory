# ADR-071 Avisos automáticos entre dispositivos

- Status: proposed
- Date: 2026-12-28
- Extends: ADR-009

## Context

Una ventana puede conservar el foco en un ordenador desatendido. Android, la web y los nodos con suscripciones decidían por separado y podían avisar a la vez.

## Decision

En Automático, cada cliente disponible solicita presentar el aviso por su identificador. Los nodos eligen como coordinador un servicio antes que un escritorio y desempatan por identificador. El coordinador reúne solicitudes durante 2,5 segundos y prioriza la interacción reciente, después Android y por último Web Push. Los clientes envían el tiempo desde la actividad, sin identificar otras aplicaciones.

El ganador tiene 3,5 segundos antes de dar paso a otro candidato. La bandeja replica la presentación en `presented_at` y la lectura en `read_at`. Cualquiera de las dos detiene el reparto. Para Web Push se toma como confirmación la aceptación del proveedor.

## Consequences

La elección añade latencia y depende de que los nodos compartan la misma vista de la malla. Si el coordinador no es alcanzable se intenta resolver localmente. Una partición, una confirmación tardía o una actualización parcial pueden producir duplicados. El núcleo sigue funcionando sin servidor dedicado.
