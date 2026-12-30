# ADR-069: Relay personal en la cuenta de Cloudflare del usuario

- Status: proposed
- Date: 2026-12-25
- Extends: ADR-032, ADR-034, ADR-055

## Contexto

Dory no expone puertos ni tiene servidor central, así que no puede recibir webhooks. El usuario necesita recibirlos aunque sus nodos estén apagados, sin copiar tokens ni usar la terminal.

## Decisión

### Recursos

Hay un relay opcional por malla: un Worker con un único Durable Object (clase `Relay`, almacenamiento SQLite) publicado en `workers.dev`, dentro de la cuenta de Cloudflare del usuario. Solo recibe, guarda y entrega eventos. Las reglas viven y se ejecutan en Dory.

### Autorización del despliegue

OAuth con código de autorización y PKCE S256, cliente público sin secreto y retorno a `http://127.0.0.1:8977/oauth/callback`, un puerto fijo porque Cloudflare exige coincidencia exacta. Si el navegador está en otro equipo, el usuario puede pegar la URL de retorno. El token de Cloudflare solo vive en memoria durante la operación y se revoca al terminar; actualizar o eliminar el relay pide un consentimiento nuevo.

Los permisos son `workers-scripts.admin` y `account-settings.read`. Crear y borrar un Worker exige el rol Admin, que alcanza a todos los Workers de la cuenta mientras dura la operación.

El nombre del script se guarda antes de desplegar y el Worker lleva las etiquetas `dory-relay` y `dory-mesh-<id>`. Reintentar actualiza el mismo recurso, y Dory nunca toca un Worker sin esas etiquetas.

### Credenciales separadas

| Credencial | Dónde está | Permite |
|---|---|---|
| OAuth de Cloudflare | Memoria del nodo, durante la operación | Desplegar, actualizar y eliminar |
| Administración | Almacén cifrado del nodo propietario. El Worker guarda su SHA-256 | Configurar webhooks, nodos y límites |
| Nodo | Almacén cifrado de cada nodo. El Worker guarda su SHA-256 | Leer y confirmar sus eventos |
| Webhook | Cifrada para cada nodo en la malla, y en el Durable Object | Firmar entregas de un webhook |

El propietario es el nodo que hizo el último despliegue. **Actualizar** se ejecuta siempre en el propietario actual y no lo cambia; solo **Hacer propietario** despliega desde otro nodo, que pasa a serlo. Cada nodo despliega la versión del relay que trae su Dory, así que es el propietario quien decide si hay una actualización, y los demás se lo preguntan por la malla.

Las dos operaciones se pueden pedir desde cualquier nodo: el que la ejecuta inicia el consentimiento, canjea el código, genera la credencial de administración y la guarda. El nodo desde el que se pide recoge el retorno en su `127.0.0.1:8977` y lo reenvía por la malla. Ese retorno no sirve sin el verificador PKCE, que no sale del nodo que la ejecuta, y ninguna credencial pasa de un nodo a otro.

### Protocolo (versión 1)

Todas las respuestas son JSON salvo el WebSocket. Los hashes son SHA-256 en hexadecimal y las claves y cifrados, base64 estándar.

- `POST /h/{webhook}`: entrada pública. Responde `202 {id}`, `200 {id, duplicate:true}`, `401`, `404`, `413`, `429` (frecuencia o cola llena) o `503`.
  - `github`: `X-Hub-Signature-256: sha256=<hex>` sobre el cuerpo. La repetición se detecta por `X-GitHub-Delivery`, obligatorio.
  - `bearer`: `Authorization: Bearer <secreto>`. `Idempotency-Key` opcional.
  - `hmac`: `X-Dory-Timestamp` (segundos Unix, margen de 5 minutos) y `X-Dory-Signature: sha256=<hex>` de `<timestamp>.<cuerpo>`. La repetición se detecta por `Idempotency-Key` o por la firma.
- `GET /health`: `{ok:true, protocol:1, version}`.
- Administración, con `Authorization: Bearer <admin>`: `PUT /admin/config` (`{nodes:[{id,public_key,token_hash}], webhooks:[{id,kind,secrets:[{value,expires_at?}],enabled}], owner_node, limits}`) reemplaza la configuración completa. Un nodo ausente queda revocado y su socket se cierra. `GET /admin/status` devuelve contadores e historial.
- Nodo, con `Authorization: Bearer <token>` y `X-Dory-Node: <id>`: `GET /node/connect` (WebSocket con hibernación que solo avisa con `{type:"events"}`), `GET /node/events?limit=20` (`{events:[Envelope], more}`), `POST /node/ack {ids:[…]}`, `PUT /node/interests {webhooks:[…]}` y `GET /node/status`.

`Envelope` es `{v:1, id, webhook_id, received_at, expires_at, ciphertext, iv, key:{epk, iv, wrapped}}`.

### Cifrado

Cada nodo genera un par ECDH P-256 y publica su clave pública (punto sin comprimir). Por evento, el Worker genera una clave AES-256-GCM y cifra `{method, content_type, headers, body_b64}` con el dato asociado `dory-relay-v1|<id>|<webhook>`. Solo guarda las cabeceras de verificación y tipo de evento. Para cada nodo envuelve esa clave con AES-GCM y una clave derivada por ECDH efímero y HKDF-SHA256, con sal `<id>` e información `dory-relay-wrap-v1|<nodo>`. El resultado se guarda antes de responder `202`. Las claves privadas no salen de su nodo.

El Worker ve el original en tránsito y conoce los secretos de los webhooks, porque debe rechazar entregas falsas antes de ocupar la cola. Por eso la confianza se deposita en la cuenta del usuario. Cada nodo vuelve a verificar la firma con el secreto recibido por la malla, de modo que la configuración del Worker no es la única barrera. Con `bearer` solo se comprueba el conocimiento del secreto, no la integridad del cuerpo.

### Entrega

Los destinatarios de un evento son los nodos que declararon interés en el webhook y los conectados en ese momento; si no hay ninguno, el nodo propietario. Cada nodo confirma después de guardar el evento en su base. El cifrado se borra cuando confirman todos o al caducar. La entrega es al menos una vez, y la base local deduplica por identificador.

Una regla tiene un único nodo que la evalúa, así que varios nodos pueden recibir el mismo evento sin ejecutarla dos veces.

### Límites

Por defecto, 24 horas, 100 pendientes por webhook, 1000 en total, 1 MiB por evento, 120 peticiones por minuto y webhook, y 7 días de historial sin cuerpos. Al superar un límite se rechaza la entrega nueva y se cuenta. Las caducidades y los rechazos aparecen en Dory.

La frecuencia se aplica antes de verificar la firma, así que quien conozca la URL, que es aleatoria, puede agotar la cuota de ese webhook sin poder entregar eventos. `X-GitHub-Delivery` no va firmado: quien consuma eventos de GitHub deduplica por la identidad del suceso, no solo por la de la entrega.

### Vinculación, rotación y revocación

Cada nodo publica en la malla su clave pública y el hash de su token (`relay_node`), y el propietario sincroniza la lista con el Worker. Revocar un nodo lo retira de la lista y no se vuelve a vincular solo. Rotar un secreto admite el anterior durante 24 horas, y revocarlo lo invalida al momento.

## Consecuencias

- Dory funciona igual sin relay, con el sondeo.
- El editor debe registrar un cliente OAuth de Cloudflare y verificar `dorlab.net` antes de que otras cuentas puedan usarlo. Sin ese identificador, Ajustes muestra que la creación no está disponible.
- Si el propietario está apagado, el relay sigue recibiendo, pero los cambios de configuración esperan.
- Un nodo nuevo no puede leer los eventos anteriores a su vinculación.
