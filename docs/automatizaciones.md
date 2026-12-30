# Relay y automatizaciones

Dory puede reaccionar a lo que pasa en GitHub, a webhooks de otros servicios y a horarios. Por ejemplo, un hilo termina su turno y Dory lo reanuda si falla la CI de su PR, sin un proceso esperando.

Dory no crea reglas por su cuenta. Las creas tú en la interfaz, o un agente cuando se lo pides.

## Relay

El relay recibe webhooks aunque tus nodos estén apagados y se los entrega cuando vuelven. Es opcional: sin él, los eventos de GitHub llegan por sondeo, con más retraso. Los webhooks genéricos sí lo necesitan.

Es un Worker de Cloudflare en tu propia cuenta. Dory no usa ningún servidor central.

### Crearlo

1. Abre **Ajustes → Relay** y pulsa **Crear relay**.
2. Autoriza a Dory en Cloudflare. Pide permiso para administrar Workers y para leer el nombre de tus cuentas. Dory no guarda ese acceso cuando termina.
3. Si tienes varias cuentas, elige una.
4. Crea un webhook y pulsa **Probar**. La entrega aparece en **Historial de entregas**.

El retorno de Cloudflare va a `http://127.0.0.1:8977`, así que lo más cómodo es hacerlo en el equipo donde se ejecuta Dory. Desde otro dispositivo, por ejemplo Android, pega en Dory la dirección a la que te lleva el navegador.

Para usar otro cliente OAuth, consulta la [configuración](configuracion.md#relay-de-cloudflare).

### Nodo propietario

El propietario es el nodo que administra el relay: guarda su credencial y le envía los cambios de webhooks, secretos, límites y nodos. Conviene que sea un nodo siempre encendido. Si está apagado, el relay sigue recibiendo y entregando eventos, pero esos cambios esperan a que vuelva. También esperan las revocaciones: el nodo revocado conserva el acceso hasta entonces.

Para cambiarlo desde cualquier nodo, abre **Ajustes → Relay → Nodos vinculados**, pulsa **Hacer propietario** en el nodo que quieras y autoriza en Cloudflare con la cuenta del relay. La operación se ejecuta en el nodo elegido, que tiene que estar encendido y actualizado. El propietario anterior puede estar apagado. Los webhooks y sus URL no cambian. Es la única forma de cambiar de propietario.

**Actualizar** aparece en **Ajustes → Relay** cuando el Dory del propietario trae una versión del relay distinta de la desplegada. Puedes pulsarlo desde cualquier nodo: se ejecuta siempre en el propietario, que tiene que estar encendido, y no lo cambia. Si el propietario ya no va a volver, haz propietario a otro nodo, que despliega su versión.

### Límites

| Límite | Valor |
|---|---|
| Conservación de un evento sin entregar | 24 horas |
| Eventos pendientes | 100 por webhook, 1000 en total |
| Tamaño de un evento | 1 MiB |
| Frecuencia | 120 por minuto |
| Historial | 7 días |

El relay cifra cada evento para tus nodos antes de guardarlo. Consulta el [ADR-069](adr/adr-069-relay-personal.md).

**Rotar secreto** muestra el nuevo una sola vez. **Desconectar este nodo** le retira el acceso y **Eliminar relay** borra el Worker de tu cuenta, para lo que pide autorización otra vez.

## Repositorios de GitHub

En **Ajustes → Relay → Repositorios de GitHub** aparecen los repositorios registrados en Dory. Pulsa **Activar webhook** para que Dory cree el webhook con tu sesión de GitHub. Si tu sesión no tiene permiso, muestra la URL, el secreto y los eventos para crearlo a mano.

También cuando un agente crea una automatización de GitHub en un repositorio que aún no tiene webhook (y el relay está activo), Dory te pide permiso sobre el composer para activarlo en un clic.

Con relay, Dory también consulta GitHub cada pocos minutos por si se pierde una entrega. **Comprobar ahora** lo hace al momento.

## Suscripciones y automatizaciones

- Una **suscripción** pertenece a un hilo. Cuando el hilo tiene al menos una, aparece en **Información del hilo → Automatizaciones**. Al archivar el hilo, termina.
- Una **automatización** no pertenece a ningún hilo. Está en **Ajustes → Automatizaciones**, junto con todas las suscripciones.

Cada regla tiene:

- **Cuándo**: eventos de GitHub, un webhook con filtros sobre su JSON, o un horario. Los filtros se combinan con «y».
- **Qué hacer**: avisarte, continuar un hilo o crear uno nuevo. Cada acción puede limitarse a un resultado y finalizar la regla.
- **Nodo que evalúa**: tiene que estar encendido. En una suscripción es el nodo del hilo.
- **Límites**: número de ejecuciones, caducidad, intervalo mínimo, agrupación y tiempo de espera de un destino.

La autonomía la decides tú: puedes pedir solo un aviso o dar instrucciones al agente. Un hilo continuado conserva sus permisos. Un agente no puede crear una regla cuyo hilo nuevo tenga más permisos que el suyo.

**Probar** comprueba la regla sin tocar ningún hilo. **Historial** muestra cada ejecución y por qué espera o falló.

### Resultado de la CI

**Termina la CI** se cumple cuando acaban todas las comprobaciones del commit actual de la PR o la rama. Los resultados de commits anteriores y de otras PR no cuentan, y un aviso repetido se procesa una vez.

Un fallo actúa en segundos. Un éxito espera alrededor de un minuto, porque GitHub registra las comprobaciones poco a poco.

### Ejemplo

Para que un hilo corrija la CI de la PR 102 y te avise al terminar:

1. Evento **Termina la CI**, con el repositorio y el número 102.
2. Si falla: **Continuar un hilo → Este hilo**, con las instrucciones que quieras.
3. Si termina bien: **Avisarme**, con **Finalizar la automatización después**.

También puedes pedírselo al agente del hilo: «cuando termine la CI de esta PR, corrige los fallos». Usa las [herramientas `automation_*`](mcp.md#catálogo).

### Situaciones a tener en cuenta

- Con el nodo de la regla apagado, la regla espera. Si tarda más de 24 horas, el relay ya habrá descartado los webhooks genéricos. La CI se vuelve a consultar en GitHub.
- El sondeo solo lee lo más reciente. Si hay varios push seguidos, puede perder los intermedios.
- Una regla que se ejecuta demasiadas veces en una hora se pausa sola.
- El contenido de los eventos se envía al agente marcado como externo y no confiable.

Consulta el [ADR-070](adr/adr-070-automatizaciones-por-eventos.md).
