# ADR-070: Imágenes de Markdown y documentos autónomos

- Status: proposed
- Date: 2026-12-27
- Extends: ADR-050 (artefactos y papelera), ADR-052, ADR-065

## Context

Una imagen puede delatar que se ha abierto un mensaje. Un documento importado, además, debe poder sobrevivir a la eliminación del worktree y al cierre del nodo que lo creó.

## Decision

- El nodo propietario del hilo resuelve imágenes dentro de la carpeta de trabajo registrada. La base es el directorio del Markdown o, en chat, la raíz. Una barra inicial indica la raíz del proyecto salvo que sea una ruta absoluta del propio workspace. La apertura queda confinada con `os.Root`. Los enlaces normales siguen su flujo. La lectura no escribe en el proyecto.
- Para HTTPS, la lectura solo consulta la caché local `image-cache/`, indexada por el hash de la URL. La descarga exige una acción que informa del dominio, la URL y la IP de salida. El nodo hace una petición nueva, sin sesión, proxy, cabecera Referer ni redirecciones. Comprueba las direcciones DNS y conecta a una IP validada conservando el nombre para TLS. Véase la [guía de OWASP sobre SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).
- El límite es 12 MiB por imagen. Se comprueba el contenido y se mantiene el binario original para conservar la animación. WebP y AVIF se comprueban por estructura y el navegador los decodifica. SVG se limita a elementos gráficos pasivos, sin estilos, referencias externas ni scripts. La interfaz solo muestra imágenes mediante objetos Blob.
- Al importar, el cuerpo contiene `![descripción](dory-image:<sha256>)`. La conversión sustituye las imágenes locales en la copia y aprovecha las externas ya descargadas. Las demás conservan la acción de descarga. Un fallo local interrumpe la conversión para evitar perder recursos.
- Cada nodo guarda una copia por contenido en `blobs/<sha256>.image`. Reutiliza el transporte de PDF, verifica el hash y recupera las imágenes al recibir cambios, al abrir y periódicamente si faltan. La caché HTTPS queda fuera de la malla. Los adjuntos de mensajes mantienen su almacenamiento.

## Consequences

La sincronización de binarios es asíncrona. Recibir el texto puede preceder a la disponibilidad offline. Archivar no borra imágenes. La limpieza tras retención de versiones o purga cuenta también documentos archivados y versiones locales restaurables. Conserva los binarios recién cargados durante el plazo de gracia de los PDF (24 horas). Una mención literal del identificador en un ejemplo puede prolongar la conservación.
