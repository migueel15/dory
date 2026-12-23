# ADR-065: Vista de referencias externas

- Estado propuesto
- Fecha 2026-12-23
- Issue #678

## Contexto

El editor del [ADR-047](adr-047-explorador-y-editor-de-archivos-del-hilo.md) está limitado a la carpeta del hilo. Una conversación puede citar documentos de otras carpetas del nodo que la ejecuta.

## Decisión

Mantener el editor confinado. Ofrecer una lectura puntual mediante POST en el nodo del hilo. Al pulsar una referencia, el panel abre una pestaña con el nombre del archivo. El servidor comprueba que la ruta absoluta figura en un mensaje del usuario o del asistente, que es un archivo regular accesible y que cumple los límites de formato y tamaño.

## Consecuencias

Los PDF internos y externos se importan al pulsar el enlace mediante el flujo de Artefactos. El hilo conserva una copia persistente y reutiliza un artefacto compatible si el contenido coincide. Los demás archivos externos se muestran en memoria. La apertura no concede permisos sobre la carpeta ni permite escribir en archivos externos o seguir enlaces simbólicos. Un cliente autenticado con acceso al hilo puede solicitar directamente un documento citado, con los permisos del proceso de Dory. La referencia en el mensaje no acredita permisos del agente.

Los HTML autocontenidos se importan como artefactos `app` del [ADR-054](adr-054-artefactos-ejecutables.md). El HTML se presenta dentro de un marco aislado con scripts y estilos integrados. No se cargan recursos de carpetas vecinas. El Markdown sigue siendo un archivo hasta que el usuario crea un documento explícitamente.
