# ADR-071 Avisos automáticos entre dispositivos

- Status: proposed
- Date: 2026-12-28
- Extends: ADR-009

## Context

Una ventana puede conservar el foco en un ordenador desatendido. Android, la web y los nodos con suscripciones decidían por separado y podían avisar a la vez.

## Decision

En Automático, cada cliente disponible solicita presentar el aviso por su identificador. Los nodos eligen como coordinador un servicio antes que un escritorio y desempatan por identificador. El coordinador reúne solicitudes durante 2,5 segundos y prioriza la interacción reciente, después Android y por último Web Push. La comparación usa el tiempo desde la actividad medido por cada cliente. Recuperar el foco no reinicia ese contador. La medida evita premiar una petición lenta, aunque dos muestras tomadas en instantes distintos no resuelven con precisión las acciones casi simultáneas.

El ganador tiene 3,5 segundos antes de dar paso a otro candidato. La bandeja replica la presentación en `presented_at` y la lectura en `read_at`. Cualquiera de las dos detiene el reparto. El nodo que presenta el aviso también confirma directamente al coordinador para frenar las solicitudes mientras se replica el cambio. Web Push dispone de 2,5 segundos en total y se confirma al aceptar el proveedor.

Para identificar una respuesta se incluye el último mensaje del turno junto a la marca de actividad en el cálculo del identificador del aviso. Para una pregunta se usa el identificador de solicitud. La interfaz compara ese valor con el contenido visible y deja la lectura pendiente si no hay coincidencia. El nodo propietario comprueba qué preguntas siguen abiertas.

## Consequences

La elección añade latencia y depende de que los nodos compartan la misma vista de la malla. De los 12 segundos de la petición, se reservan al menos 3,5 para decidir localmente si el coordinador no responde a tiempo. Una partición, una confirmación tardía o una actualización parcial pueden producir duplicados. El núcleo sigue funcionando sin servidor dedicado.
