# ADR-081: Lectura de mensajes por MCP

- Status: accepted
- Date: 2027-01-02

## Contexto

Los agentes consultan otros hilos tanto para comprobar su estado como para recuperar documentos extensos. El resumen de 4000 caracteres perdía el resto del texto y el historial solo reside en el nodo propietario.

## Decisión

Mantener `get_thread` en el núcleo MCP y separar dentro de la misma herramienta las ventanas de mensajes visibles, delimitadas por ID, y las páginas de un mensaje, de hasta 16 000 puntos de código Unicode. Para hilos remotos se reutilizan la vista `?view=light` y la consulta `/messages?id=…` de la API del propietario a través de la malla autenticada.

## Consecuencias

Los nuevos mensajes al final del hilo no desplazan el cursor de las ventanas anteriores. Las páginas reflejan el texto disponible en cada lectura, que puede crecer durante una respuesta en curso.

El límite se aplica a la respuesta MCP. Para cada ventana remota viaja la vista ligera del historial y para cada página viaja el mensaje solicitado completo. El propietario debe estar accesible y admitir la ruta correspondiente. No se replica la conversación ni se amplía el catálogo de herramientas.
