# ADR-055: Conectores MCP y pasarela centralizada

- Status: accepted
- Date: 2026-12-06

## Context

Usar integraciones externas (Notion, Linear, Figma, Google Calendar, Gmail, Drive…) exigía configurar un servidor MCP remoto en cada arnés y repetir el login en cada CLI y en cada nodo. Dory ya inyecta su propio MCP `dory` en todos los arneses gestionados con una credencial por hilo (ADR-025 y ADR-037), así que ese servidor es el lugar natural para centralizar el acceso a conectores sin tocar la configuración de cada arnés.

El catálogo vive en la malla replicada (ADR-007 y ADR-032), donde no pueden viajar secretos. A la vez, la tarea #439 pide soportar MCPs remotos con OAuth 2.1, credenciales propias para servicios self-hosted como Google, y que un conector autorizado en un nodo esté disponible en el resto. Además, #438 cambiará cómo se decide el ámbito de un hilo y #440 evaluará la carga diferida de herramientas, así que la solución no debe acoplarse a ninguno de los dos.

## Decision

- **Pasarela dentro del MCP `dory`.** El catálogo se agrega al servidor MCP que cada arnés ya registra (`/mcp?thread=`). Cada herramienta se publica como `<slug>__<tool>` (doble guion bajo, que ninguna herramienta propia usa), con el esquema de entrada del upstream intacto y el ámbito `write` de la credencial del hilo. Ningún arnés necesita configuración nueva y los clientes externos con token heredan el mismo catálogo. Es también el punto de extensión de #440: la pasarela puede listar todo en modo *eager* o exponer `connector_search`/`connector_call` en modo *lazy* sin cambiar el resto.
- **Catálogo replicado y secretos locales.** La definición del conector (nombre, URL, ámbito, tipo de autenticación y parte pública de OAuth) se replica como entidad `connector`. Los tokens, el `client_secret` BYO y el cliente registrado por DCR viven solo en el nodo que autorizó (`owner_node`), en la tabla local `connector_credentials`, cifrados con AES-256-GCM. La clave de 32 bytes está en `<datos>/connectors.key` con permisos `0600` y no se replica; el `connector_id` es el dato asociado del cifrado. Nada sensible entra en el oplog, en los logs ni en las respuestas de la API. Los demás nodos reenvían las llamadas por la malla mTLS en `/peer/v2/connectors/{id}/tools` y `/peer/v2/connectors/{id}/call`, y el nodo dueño habla con el upstream.
- **Ámbitos desacoplados con `ScopeResolver`.** Cada conector declara `chat`, `code` o `both`. Un `ScopeResolver` decide el ámbito del hilo: con proyecto ⇒ `code`, sin proyecto ⇒ `chat`, cliente externo sin hilo ⇒ `both`. Solo el resolver cambia con #438; el catálogo, la autenticación y la pasarela no dependen de él.
- **OAuth 2.1 estándar y BYO.** Los conectores estándar usan descubrimiento de metadatos (RFC 9728 y RFC 8414), registro dinámico del cliente (RFC 7591) y PKCE S256 con `state` de un solo uso; el callback es `https://<origen>/api/connectors/oauth/callback` cuando el navegador llega al nodo por HTTPS (p. ej. Tailscale desde el móvil) y loopback en `127.0.0.1:<puerto>/api/connectors/oauth/callback` en otro caso; si cambia el callback, el cliente dinámico se vuelve a registrar. Para Google se ofrece un preset *BYO Credentials*: el usuario aporta su `Client ID` y `Client Secret` de Google Cloud, el servidor de autorización es `accounts.google.com` y la URL MCP remota del preset se puede editar. Los tokens se refrescan poco antes de caducar; un `invalid_grant` deja el conector en `needs_auth`.
- **Solo servidores remotos HTTP (streamable).** Quedan fuera de esta tarea los conectores por stdio y cualquier ejecución local de código de terceros.

## Consequences

- Una autorización en Dory sirve para todos los arneses y nodos emparejados; no hay logins repetidos ni configuración de MCPs externos por CLI.
- El catálogo no expone secretos por el oplog, pero cada nodo depende de que el nodo dueño esté encendido y alcanzable para usar sus conectores. Si el dueño está apagado, la herramienta falla con un error de pasarela.
- Perder `<datos>/connectors.key` obliga a reconectar los conectores de ese nodo: el cifrado no se puede recuperar, que es el comportamiento buscado.
- El modelo BYO obliga al usuario a crear su aplicación OAuth en Google Cloud; a cambio, Dory no necesita una aplicación OAuth central ni custodiar credenciales de Google.
- La pasarela añade latencia por el salto de malla y el refresco de tokens, y el catálogo de herramientas se cachea (con invalidación al cambiar el conector) para no golpear al upstream en cada turno.
- Los resultados de las herramientas upstream se devuelven sin filtrar; el agente ya trata el contenido externo como no fiable.
