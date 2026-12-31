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

### Permisos del agente

Con **Acceso total**, cualquier agente o subagente puede gestionar todas las reglas y suscripciones de la malla, incluidas las creadas por ti o desde otros hilos, proyectos y nodos. Puede elegir el evaluador de una regla independiente, cambiar sus acciones y destinos, pausarla, reanudarla, probarla, consultar el historial, cancelar ejecuciones pendientes y eliminarla. Al editar se conserva la autoría original.

Una suscripción solo puede avisar o continuar el hilo suscrito. Para cambiar de hilo hay que crear otra. El nodo del hilo evalúa la suscripción. En una regla independiente puedes combinar destinos y ordenar los nodos preferidos de cada hilo nuevo.

Con **Pide aprobación**, MCP limita el listado y la gestión a las suscripciones del hilo y a las reglas que creó. El agente solo puede suscribir o continuar su propio hilo y los hilos nuevos requieren aprobación. No puede elegir otro evaluador, consultar el catálogo de opciones, lanzar pruebas ni cancelar ejecuciones individuales. Los permisos desconocidos nunca conceden acceso total. En un chat lateral también se aplica el límite de su anfitrión.

La [guía de MCP](mcp.md#catálogo) detalla las herramientas. Consulta también el [ADR-080](adr/adr-080-permisos-de-automatizaciones.md).

### Qué ocurre si cambia el destino

- **Suscripción de un hilo.** Al eliminar el hilo también se elimina la suscripción. Si lo archivas, finaliza. Puedes reanudarla manualmente tras restaurar el hilo.
- **Continuar un hilo existente.** Al borrar todos los destinos fijos se elimina la regla si no queda otra acción. Si quedan avisos u otros destinos, se omite la acción afectada. Si todos los destinos restantes están archivados, la regla se pausa y se reanuda al restaurar alguno. Se respetan las pausas manuales.
- **Crear hilo nuevo la primera vez y reutilizarlo.** Cada acción recuerda su propia conversación aunque cambie el nodo evaluador o caduque el historial. Si se archiva o elimina, la próxima ejecución crea otra. Cambiar de proyecto, permisos, modelo, razonamiento, modo o worktree también inicia otra conversación y conserva la anterior.
- **Nuevo hilo.** Cada ejecución crea una conversación independiente.

Si eliges un grupo, Dory comprueba la pertenencia antes de enviar el mensaje, incluso cuando reutiliza un hilo. Si desagrupas los hilos o eliminas el último miembro, la siguiente ejecución recupera el grupo con su nombre, color e icono. Si lo archivas, se conserva el archivo y se crea un grupo activo equivalente. Para evitar que vuelva a agruparse, quita el grupo en la automatización.

Si faltan datos de sincronización, la ejecución espera hasta el límite configurado. Si el grupo desapareció antes de que Dory guardara sus datos de recuperación, selecciona un grupo en la regla. Si modificas o reordenas las acciones, las ejecuciones pendientes con la configuración anterior se cancelan.

**Usar un worktree nuevo** requiere un proyecto con Git y al menos un commit en la máquina elegida. Al quitar el proyecto se desmarca la opción. Las reglas antiguas que pedían un worktree sin proyecto se corrigen al procesarlas en su nodo evaluador.

Consulta el [ADR-079](adr/adr-079-destinos-de-automatizaciones.md).

### Qué evento elegir

| Qué quieres esperar | Evento y condición |
|---|---|
| Toda la CI de una PR | `ci.finished` con `number`. Sigue el último commit de la PR. |
| Toda la CI después del merge | `ci.finished` con `branch` igual a la rama de destino. Omite `number` y `sha` para seguir nuevos commits. |
| Un workflow concreto | `workflow.finished` con el nombre exacto en `workflow`. Cada intento tiene su propio resultado. |
| Un job o un check | `job.finished` o `check.finished`. Puede haber fases pendientes. El nombre del workflow está disponible para los jobs. |
| Un estado de commit | `status.changed`. Puede estar pendiente. Filtra por resultado si solo te interesa el estado final. |
| Actividad de una PR | `pull.opened`, `pull.updated` (commits), `pull.ready`, `pull.labeled`, `pull.merged` o `pull.closed` (cierre sin merge). La rama es la de origen. |
| Revisiones y comentarios | `review.submitted` con el resultado de la revisión o `comment.created` para un comentario en una issue, PR o línea de código. |
| Issues y ramas | `issue.opened`, `issue.closed`, `issue.reopened`, `issue.labeled` o `push` a una rama. |
| Webhook externo | `webhook.received` con el identificador del webhook. Todos los filtros JSON deben cumplirse. Una ruta ausente tampoco cumple «distinto de». |
| Horario | `schedule.due` en la fecha, intervalo o calendario configurado. |

Los filtros exigen que el dato exista en el evento. Por ejemplo, aplicar un filtro de autor o etiqueta a la CI agregada impide que coincida. Para seguir etiquetas usa los eventos de etiquetado.

### Resultado de la CI

Al llegar un webhook, Dory consulta el commit actual, los workflows de Actions, las suites, los checks y los estados de commit. Espera a que terminen las fases conocidas, aunque todavía falten jobs por arrancar dentro de un workflow. Ignora las suites vacías en cola de aplicaciones externas. Si todo se ha omitido o es neutral, sigue esperando. Un fallo tiene prioridad sobre una cancelación y esta sobre un éxito.

Con `ci.finished`, el filtro `workflow` exige que ese workflow haya participado en la CI. El resultado sigue siendo el del conjunto. Si `release` termina bien y `android` falla, la CI ha fallado. Si un workflow independiente solo se crea más adelante, GitHub aún no permite saber que llegará. Para esperar esa fase, indica su nombre en el filtro.

Dory también consulta la CI al activar la regla y comprueba el commit y el intento antes de actuar. Una entrega repetida no debe repetir la acción. Un filtro `sha` solo acepta el commit vigente si coincide con ese prefijo. Si la rama avanza, la regla con el SHA anterior puede quedarse esperando.

### Aviso en el chat tras publicar

1. Si la PR sigue abierta, suscribe el hilo a `pull.merged` con el número de la PR. Al reanudarse, comprueba el destino. Si ya está fusionada, pasa directamente al siguiente paso.
2. En Dory, usa `ci.finished`, repositorio `migueel15/dory`, rama `main`, workflow `release` y resultado `success`. Sin número de PR ni SHA, si un nuevo merge cancela la ejecución anterior, la regla sigue a la nueva.
3. Elige **Continuar un hilo** para recibir la respuesta en el chat. Pide verificar que el commit validado incluye la fusión y que la versión está publicada en Releases. Para un solo aviso, marca **Finalizar la automatización después**. **Avisarme** genera una notificación.

En este repositorio, `ci-ok` puede terminar antes de `publish`. Algunos cambios, por ejemplo de documentación, pueden pasar la CI sin publicar una versión. El filtro por rama sigue la punta de la rama y por sí solo no comprueba la ascendencia del commit.

### Horarios

Los intervalos de `every_minutes` parten del minuto de activación o reanudación. Una regla de cinco minutos activada a las 12:03:30 vence a las 12:08:00, 12:13:00 y así sucesivamente. El mínimo es de cinco minutos. La entrega puede tardar si el nodo está ocupado o la regla agrupa eventos.

Los calendarios diarios y semanales cuentan fechas locales incluso al cambiar la hora. Si el día mensual no existe se usa el último del mes. Tras una desconexión se recupera como máximo el último vencimiento recurrente si tiene menos de una hora de retraso. Las fechas únicas se recuperan aunque haya pasado más tiempo.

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

Consulta el [ADR-070](adr/adr-070-automatizaciones-por-eventos.md) y el [ADR-078](adr/adr-078-confirmacion-de-ci.md).
