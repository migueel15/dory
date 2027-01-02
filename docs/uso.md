# Uso

## Inicio

La pantalla inicial es un chat. Eliges proyecto y agente (proveedor, modelo, razonamiento y permisos) y escribes. Con **Modo plan** activado, la conversación crea una tarea y un hilo que la define con el agente; el plan lo acepta solo el usuario.

## Modo Chat y Modo Código

En la pantalla de inicio, el selector **Código / Chat** elige qué tipo de hilo vas a crear. La elección se fija al crearlo: un hilo no cambia de modo después.

- **Código** trabaja sobre un proyecto: eliges entorno, proyecto, checkout o worktree y rama. El agente puede ejecutar comandos, editar archivos y usar todas las herramientas de Dory.
- **Chat** es una conversación general sin repositorio ni worktree: no se eligen proyecto ni rama y el agente no puede usar shell ni editar archivos. Solo ve las herramientas de artefactos, memorias, skills, hilos, interfaz y navegador; no tiene tareas, planes, PRs, servicios, terminal ni dispositivos. En el panel del hilo no aparecen las pestañas de cambios, archivos, terminal ni plan, y la bandeja lo marca con el icono de chat y el filtro **Chats**.

En **Ajustes → Hilos**, **Modelo para chats** elige el modelo por defecto de los hilos nuevos en modo Chat; si no está configurado se usa el modelo por defecto. Puedes cambiarlo dentro de cada hilo, y los subagentes heredan el modo del hilo que los crea. Ver [ADR-055](adr/adr-055-modo-de-hilo.md).

## Subagentes en el listado de hilos

Cada hilo se cuenta en su propia sección. Si el orquestador trabaja con siete subagentes en marcha y otros tres necesitan ayuda, **Trabajando** cuenta ocho hilos y **Te necesitan** cuenta tres. El orquestador conserva su tarjeta completa en **Trabajando**. En **Te necesitan** solo aparecen su proyecto y título como referencia sobre los tres hijos.

**Te necesitan** abre todos los subagentes pendientes, primero las solicitudes y después los errores. En las demás secciones, pulsa la fila de iconos para ver los cinco primeros hijos y **Mostrar 5 más** para continuar. La flecha a la izquierda del padre permite abrir y cerrar el árbol. El título abre la conversación.

Al desplegar el árbol, la fila de iconos se sustituye por una línea por hijo con su estado, título e icono del modelo. Con el árbol cerrado, cada icono lleva un punto de estado. El amarillo indica una solicitud, el rojo un error, el azul trabajo en curso, el verde un resultado sin leer y el gris un resultado leído o un nodo sin conexión. **+N** indica cuántos iconos quedan fuera de la fila.

## Cambiar de proveedor en un hilo

Cuando termine el turno, abre el selector de modelos del hilo y elige un modelo en otro proveedor. Al enviar el siguiente mensaje, el proveedor recibe un extracto de la conversación y continúa en el mismo hilo y directorio de trabajo. En conversaciones largas, el extracto prioriza la petición inicial y los mensajes recientes. Vuelve a adjuntar cualquier archivo anterior que el nuevo proveedor necesite. Al elegir otro modelo, se muestra un separador pendiente. Si vuelves al modelo del último turno, el aviso desaparece. Al enviar con el modelo nuevo, el separador se guarda en el historial e indica si se transfirió contexto a otra sesión.

## Chats laterales

Permiten consultar otra idea en el panel derecho mientras el hilo principal sigue trabajando. Se abren tras el primer mensaje del hilo:

- **+ → Chat lateral** abre uno vacío sin iniciar ningún turno.
- `/btw <petición>` o `/side <petición>` abre uno nuevo y la envía. Sin texto, vuelve al lateral activo o al último.
- Al seleccionar texto de una respuesta, **Preguntar en chat lateral** deja la cita en el borrador del lateral.

Cada lateral hereda modelo, esfuerzo, modo y permisos, que puedes cambiar salvo para superar los permisos del principal. Recibe el texto visible del principal desde el último `/clear`, con recortes si es largo, pero no sus adjuntos ni el estado de sus herramientas. En modo Código comparte carpeta y rama: los cambios en disco afectan a los dos.

Los laterales aparecen en **Detalles del hilo → Chats laterales**, no en la lista general. Desde su pestaña puedes **Añadir al chat** (una referencia en el borrador principal), abrirlo en la vista principal, crear un hilo en otro proyecto con su contexto o eliminarlo. También puedes mencionarlo con `@`. Cerrar la pestaña conserva la conversación; solo se descarta si está vacía y sin borrador.

Para pasar algo al principal, pídelo en el lateral: «cuéntaselo al principal» o «mándaselo al principal para que lo implemente». El mensaje aparece como tarjeta y, si el principal está ocupado, queda en cola.

En **Ajustes → Apariencia** eliges si laterales y subagentes se abren en el panel o en la vista principal; Ctrl/Cmd+clic o el botón central usan el otro destino.

Limitaciones: no se pueden abrir desde otro lateral ni desde un subagente, no permiten volver a un mensaje anterior y un hilo con laterales activos no se puede mover a otro entorno.

## Responder a las preguntas del agente

Las preguntas pendientes se reúnen en un panel encima del cuadro de mensajes, con una pestaña por cada una si hay varias. El icono de pausa marca las que bloquean al agente y el reloj las que no. Todas se contestan igual: elige una opción o escribe tu respuesta en el cuadro y pulsa Enter. Si ya has escrito algo, la opción queda marcada y se envía junto con el texto.

El selector **Responder | Chat** indica a dónde va lo que escribes. Por defecto es la respuesta, con una excepción: si la pregunta llega con un mensaje empezado, sea texto, archivos, citas o un dictado en curso, el cuadro sigue en **Chat** y vuelve a **Responder** al enviarlo.

- Al pasar a **Chat**, lo que hayas escrito se va contigo. El cuadro se queda en **Chat** hasta que vuelvas a **Responder** o llegue otra pregunta.
- Al pasar a **Responder**, el mensaje a medias se guarda. **Usar mi borrador** lo convierte en la respuesta.

Un mensaje al chat no responde a ninguna pregunta. Si el agente está ocupado o esperando, se pone en cola.

Responder a una pregunta no afecta a las demás, y cada una conserva su texto, sus archivos y las opciones marcadas aunque cambies de pestaña o de hilo o recargues la página. Forman parte del borrador del hilo: la lista lo marca como **Borrador** y al descartarlo se borran. Si la pregunta se cancela o caduca mientras la contestas, lo escrito pasa al mensaje del chat. La flecha pliega el panel y deja el cuadro para el chat; se abre solo si llega otra pregunta que bloquea.

Las que bloquean se pueden cancelar u omitir. En las demás hay que contestar todas las preguntas de la pestaña. Su tarjeta del historial indica si la respuesta está enviándose, en cola, entregada o sin confirmar. Si el proveedor no admite entrada durante el turno, la respuesta espera en la cola y se puede retirar. Detener el hilo cancela las respuestas en cola.

## Citar texto

Selecciona texto con un hilo abierto y elige **Citar** para añadirlo al mensaje, o **Responder** para escribir una respuesta a ese fragmento. Las citas se apilan encima del cuadro de mensaje. Pulsa una cita para escribir o cambiar su comentario antes de enviar, o quítala con su ×. Al enviar, se incluye cada fragmento con su respuesta y el texto que hayas escrito en el cuadro principal.

## Referencias

En el cuadro de mensaje, `@` busca modelos, entornos, artefactos y archivos (los artefactos del hilo salen primero, y después los demás del proyecto y los generales; al enviar, el mencionado queda vinculado al hilo); `$`, skills; `/`, al inicio, comandos; y `#`, las issues y pull requests del proyecto, por número o por palabras del título. Al abrirse muestra las abiertas; al escribir busca también en GitHub entre las cerradas, por número exacto o por palabras completas. Las issues y pull requests llevan el color de su estado: verde si están abiertas, gris si son borradores o issues no planificadas, rojo si tienen conflictos o se cerraron sin fusionar y morado si la pull request está fusionada o la issue, cerrada. `#` requiere que el proyecto tenga un repositorio de GitHub. Cada referencia se ve con su icono y un nombre corto, y al pasar el ratón muestra el detalle. El agente recibe la ruta, el enlace, el modelo completo o el identificador del entorno.

Un clic en una referencia la abre, tanto en los mensajes como en el cuadro de mensaje: los archivos y artefactos, en el panel lateral; las webs, en el navegador; las issues y pull requests, en su vista de Dory; los entornos, en **Entornos**; y las skills del catálogo de Dory, en **Skills**. Las que se pueden abrir se subrayan al pasar el ratón. Los archivos Markdown, HTML y PDF, también los PDF adjuntos, se abren en **Vista previa** solo para verlos; **Guardar como artefacto** los convierte en un artefacto vinculado al hilo. En el cuadro de mensaje, un clic en un modelo abre el selector para cambiarlo. También se reconocen `propietario/repo#613` y, si el proyecto tiene un solo repositorio, `#613`. Un número de una sola cifra solo se enlaza si es una issue o pull request abierta.

## Imágenes y archivos

Pega una imagen o añádela con el botón **Adjuntar**. En el móvil, el botón **+** del cuadro de mensaje abre un menú con **Cámara**, **Fotos** y **Archivos**, además de las skills, las referencias y las opciones del hilo. La miniatura queda junto a tu mensaje en el historial.

Un PDF se adjunta igual que cualquier archivo y el agente lo recibe con el mensaje. Al pulsarlo, antes o después de enviarlo, o al pulsar una referencia del agente a un PDF, se abre en el visor del panel derecho.

Pulsa una imagen para ampliarla. Dentro, un clic, la rueda o el pellizco cambian el zoom. Se cierra con Escape, pulsando fuera de ella o, en el móvil, deslizando hacia arriba o hacia abajo.

Con el clic derecho, o manteniendo el dedo en el móvil, sobre una imagen, un vídeo, un adjunto o una referencia a un archivo se abre un menú con sus acciones: copiar, descargar, compartir o ampliar, según el archivo y el dispositivo. En la app de Android, **Descargar** lo guarda en Descargas y **Compartir** abre el menú del sistema, con un máximo de 200 MB por archivo.

## Proyectos

En **Nuevo proyecto → Carpeta local** puedes elegir cualquier directorio existente del nodo, incluso uno vacío. Dory abre ahí los hilos sin inicializar Git. Si la carpeta está dentro de un repositorio, detecta la raíz superior y mantiene la carpeta elegida. Por ejemplo, `Universidad/IA` y `Universidad/IOT` pueden tener hilos y tareas independientes y compartir el historial de Git.

Con commits disponibles puedes elegir un worktree. El hilo se abre en la misma subcarpeta dentro del árbol elegido. Si la rama no incluye esa carpeta, elige otra rama o trabaja en el checkout actual. En un checkout compartido, cambiar de rama afecta a todos los proyectos que lo usan.

El detalle de un proyecto reúne su icono y color, el repositorio vinculado, los entornos que lo tienen con su ruta y un resumen de tareas y memorias. Pulsando el icono se elige entre las pestañas **Iconos** (todo Phosphor), **Emojis** y **Monograma** (por defecto, las letras del nombre, editables), además del color; se sincronizan entre entornos y se ven en selectores, barra lateral, hilos y tarjetas. **Añadir entorno** y **Cambiar ruta** eligen la carpeta en un entorno conectado. **Seleccionar** y **Archivar** están en el menú `⋯`.

## Tareas

El kanban tiene estas columnas, que se calculan solas a partir de los hilos y de la PR de la rama:

| Columna | Cuándo |
|---|---|
| Entrada | Ideas capturadas, sin decidir |
| Por hacer | Lista para lanzar, con o sin plan |
| En curso | Un hilo trabaja o la PR está en borrador |
| Te necesita | El hilo te espera o falló, el CI falla o piden cambios |
| En revisión | PR lista, con review pendiente |
| Para fusionar | PR aprobada o sin review pedida; fusionar es decisión tuya |
| Done | PR fusionada, o tarea marcada como hecha a mano sin PR |
| Cancelled | PR cerrada sin fusionar, o tarea cancelada |

A mano se mueven tareas entre Entrada, Por hacer y Cancelado. Con **Marcar como hecha** (menú rápido o menú de la tarea) una tarea pasa a Terminado cuando su trabajo fue directo a `main` y no tiene PR; si tiene una PR sin fusionar (abierta, en borrador o cerrada) se rechaza, y con una PR fusionada ya está en Terminado sola. La PR manda: si a una tarea hecha a mano se le asocia después una PR sin fusionar, vuelve al flujo normal. **Reabrir** devuelve las tareas hechas a mano o canceladas a Por hacer; no desarchiva sus hilos. Cada tarjeta muestra su rama, su PR y un único icono de estado: azul trabajando, naranja te necesita, azul CI en curso, ámbar review, verde lista, morado fusionada, rojo fallo y gris inactiva. El tooltip explica el estado.

Al abrir una carta ves su título, estado y descripción. El botón **Abrir PR** y la referencia **PR #…** llevan al detalle de la pull request en Dory. Los enlaces al repositorio y a la issue abren GitHub cuando están disponibles. Los hilos y las tareas de las que depende se abren desde sus nombres. En pantallas anchas, las referencias y dependencias quedan a la derecha.

En el detalle de una tarea puedes:

- Usar **Editar tarea** para cambiar el título, la descripción, el repositorio, la issue o la PR.
- Gestionar sus dependencias y usar las acciones al pie de la carta para cambiar el estado o archivarla.
- Pulsar **Definir plan** para elegir el entorno y el modelo en el panel bajo el botón. **Abrir hilo** inicia la definición con el agente.
- Usar **Revisar plan** para abrir y aceptar un plan pendiente. Un plan existente se abre plegado y su encabezado muestra el estado y la revisión.
- Pulsar **Implementar** con un plan aceptado. El mismo panel permite elegir el entorno y el modelo. **Abrir hilo** crea la rama y su worktree y lanza el agente.

Para implementar, las dependencias deben estar resueltas.

## Artefactos

Un artefacto es un documento de Dory, no un fichero del repositorio ni el plan de una tarea. Puede ser general o de un proyecto, se vincula a uno o varios hilos y se replica por la malla. Los tipos son el documento Markdown, el PDF, la pizarra y la app de React, con un cuerpo de hasta 1 MB. Todos los nodos deben estar actualizados para verlos.

- En el panel lateral de un hilo, la pestaña **Artefactos** lista los vinculados; **Añadir** busca entre los del proyecto y los generales o crea un documento o una pizarra. La pestaña se abre sola cuando el agente crea o cambia uno.
- El documento se guarda solo tras una pausa al escribir. Si el agente lo cambió a la vez, se fusionan las dos ediciones como en el plan.
- La **pizarra** es un editor Excalidraw con el aspecto de Dory minimalista (sin biblioteca, ayuda, zoom ni deshacer/rehacer en pantalla; el zoom y deshacer siguen con la rueda y el teclado; el menú tiene cuadrícula, buscar, exportar imagen y limpiar), con trazo fino por defecto, dentro del panel o a pantalla completa; a pantalla completa ocupa toda la sección, con la caja del hilo flotando encima. Se guarda sola tras una pausa. Lo que dibuja el agente aparece en vivo y se fusiona elemento a elemento con lo que estás dibujando. En el panel lateral, una pastilla abajo a la derecha ofrece **Comentar** (al pulsarlo, arrastra o pulsa sobre lo que quieres comentar; al soltar se abre el comentario con su recorte, para enviar o añadir al borrador; pulsar fuera lo cierra y deja seguir eligiendo). A pantalla completa, el mismo modo se activa con el icono del bocadillo en la caja del hilo. Mientras está abierta, el editor guarda un PNG de la pizarra para que el agente pueda verla. Los trazos a mano alzada tienen siempre grosor uniforme y fino, sin presión del lápiz ni afinado por velocidad; el grosor se elige en el panel de propiedades. Todavía no admite imágenes pegadas.
- Para ver un artefacto más grande desde un hilo, usa **Pantalla completa** en la cabecera del panel lateral. Es el único botón para ampliar: sirve para cualquier pestaña.
- La sección **Artefactos** de la barra principal los lista todos, con búsqueda por título y contenido, filtros por proyecto y tipo, y la papelera para restaurar.
- Al abrir un artefacto desde esa sección, la vista ocupa todo el espacio junto a la barra lateral y, en el móvil, toda la pantalla. Los cuatro tipos comparten la cabecera y una caja de mensaje flotante. Al enviar el mensaje, el artefacto sigue a pantalla completa.
- En la caja flotante puedes escribir, dictar y enviar. El botón a la izquierda del micrófono permite cambiar el modelo y el razonamiento. Abre **+** para adjuntar archivos, insertar referencias o elegir skills. Al empezar un hilo, ahí también eliges el entorno y, si el proyecto tiene ramas, el espacio de trabajo y la rama.
- El mensaje siempre se refiere al artefacto abierto, y en un PDF, también a la página que estás viendo: el agente lo recibe aunque no lo escribas. La lengüeta de encima de la caja muestra a qué hilo va. Desde **Artefactos** es el vinculado con actividad más reciente, o uno nuevo si todavía no hay ninguno; ahí puedes pulsarlo para elegir otro, empezar uno nuevo o ir al hilo; lo que hayas escrito se conserva. Con comentarios o adjuntos en la caja no se puede cambiar de hilo. Dentro de un hilo, el mensaje va siempre a ese hilo, y `⋯` ofrece **Nuevo hilo con este artefacto**. El bocadillo cuadrado con líneas, a la derecha de la lengüeta, despliega hacia arriba la última respuesta del agente. Mientras trabaja, la lengüeta dice qué hace y, al terminar, **Ha respondido**. En los PDF, **+** incluye además las opciones para explicar y resumir.
- El bocadillo redondo permite comentar en los cuatro tipos de artefacto. Selecciona, escribe el comentario y envíalo o añádelo al mensaje. Cada tipo selecciona a su manera:
  - **Documento**: bloques de texto, como en los planes. Arrastra para tomar varios, pulsa un título para tomar su sección y usa Mayús o Ctrl para sumar o quitar bloques. En el móvil, cada toque suma o quita un bloque y arrastrar desplaza el documento. Se cita su Markdown.
  - **PDF**: una zona de la página, con su recorte y el número de página.
  - **Pizarra**: los trazos y elementos que marques, con su recorte.
  - **App de React**: una zona de la vista previa, con su captura y los textos que contiene. Si la página no se puede capturar, como un HTML importado, se envía solo la descripción. En la vista de código se cita el texto marcado.
- Al añadir un comentario al mensaje, su marco se queda dibujado en gris sobre el artefacto hasta que envías el mensaje o quitas la cita. Así puedes recorrer el artefacto, marcar varias partes y verlas todas. El bocadillo del borde del marco abre el comentario para cambiarlo o quitarlo; también puedes hacerlo pulsando la cita en la caja. Con ratón, el modo de comentario sigue activo para marcar la siguiente parte; en el móvil se desactiva después de marcar una zona, para que puedas desplazar la página, salvo en los documentos. Si el contenido cambia, el marco sigue a su texto o a sus elementos; si desaparecen, el marco se quita y la cita se conserva.
- Si todavía no hay hilo, el comentario enviado lo crea. En el panel lateral del ordenador, el botón **Comentar** hace lo mismo.
- Con el panel al lado del chat, los mensajes se escriben en el chat; el artefacto solo ofrece **Comentar** y, en los PDF, **Preguntar**. Si la ventana es estrecha, como en el móvil o una tableta, el panel tapa el chat y la caja completa aparece en él, sin ampliar el artefacto. Lo que dejes escrito pasa a la caja del chat al cerrar el panel, y al revés. El comentario se abre justo encima del teclado. El artefacto se mantiene en su sitio al abrir el teclado, también si buscas texto o escribes al hilo.
- El menú de tres puntos de la cabecera reúne las herramientas del artefacto. En los PDF, la navegación y el zoom quedan a la vista.
- El historial de versiones es una referencia reciente: los guardados seguidos de quien escribe se agrupan en una versión (como mucho una cada 15 minutos de edición continua) y cada nodo conserva las 50 más recientes del último mes. La versión actual nunca se borra.
- Enviar a la papelera conserva los vínculos. Los artefactos archivados aparecen también en **Ajustes → Mantenimiento → Papelera**, donde se pueden restaurar o borrar para siempre, y se borran solos al cumplir la retención de la papelera, con su historial, su vista previa y los PDF que ya nadie usa.

## Hilos

La bandeja reúne los hilos de todos los nodos, con filtros (activos, te necesitan, trabajando, archivados).

- **Chat:** muestra en directo el razonamiento, las herramientas y los planes del agente. Lo que escribas mientras trabaja se pone en cola; el botón de parar interrumpe el turno.
- **Cola tras reiniciar:** la cola de mensajes se guarda en disco. Tras reiniciar el nodo se carga y se muestra, pero no se ejecuta sola: envíala con reconducir o envía otro mensaje.
- **Hilos de otras máquinas:** se abren a través de su nodo; si ese nodo está apagado, el hilo no está disponible.
- **Acciones:** renombrar, fijar y archivar. Archivar borra el worktree.
- **Cambios:** ver el diff del worktree contra la rama base. Si tu copia local de esa rama está atrasada, se compara con la de `origin`.
- **Archivos:** explorador, editor en tiempo real, buscador global y vista de diferencias del directorio de trabajo del hilo (tanto local como en cores remotos). Muestra todos los archivos —incluidos los ocultos e ignorados por `.gitignore`, atenuados—, indicadores de `git status`, filtro rápido **Solo modificados** y gestión desde el árbol (crear, renombrar y borrar con confirmación). Permite abrir varias pestañas (con indicador de cambios sin guardar), editar con CodeMirror 6 y modo Vim opcional (`Ctrl/Cmd+S` o `:w` para guardar), buscar texto en el proyecto (`Ctrl+Shift+F`) y alternar entre **Editor** y **Diff**. Cuando el agente modifica un archivo abierto sin cambios locales, se actualiza solo; si tienes ediciones sin guardar, avisa para *Recargar*, *Ver diff*, *Combinar* o *Mantener lo mío*.
- **Terminal:** shell real del nodo que ejecuta el hilo, varias por hilo y renombrables (doble clic en la pestaña). Arranca en el worktree del hilo; si no lo tiene, en la ruta del proyecto en ese nodo; si no, en tu carpeta personal. La shell sigue viva al salir del hilo, cerrar el panel o recargar: al volver se reconecta y se ve la salida reciente (hasta 256 KB). Muere al cerrar la pestaña o al parar Dory. Con el foco en la terminal, todas las teclas van a la shell (los atajos de Dory no se disparan); copiar y pegar con Ctrl+Shift+C y Ctrl+Shift+V. En Windows necesita 10 1809 o posterior. En el panel lateral, el ratón enfoca la vista bajo el puntero, y al volver al chat el foco regresa al compositor.
- **Servicios:** en Linux, la información del hilo muestra los puertos TCP de procesos marcados con el identificador del hilo y permite detenerlos cuando no comparten grupo con el agente ni con una shell. Los procesos que no conservan la marca no aparecen. Los enlaces HTTP se abren en el navegador externo cuando el hilo pertenece al nodo consultado. Los puertos de otros entornos se muestran sin enlace local.
- **Planificar esta conversación:** el botón del compositor solicita un plan al agente del mismo hilo sin enviar el borrador. Si está trabajando, la solicitud se encola. El agente reutiliza la tarea vinculada o crea y vincula una; solo el usuario acepta el plan.
- **Plan** abre el documento de la tarea en lectura, tanto en el panel del hilo como en la ficha. Muestra tablas, imágenes, diagramas Mermaid, gráficos Vega-Lite y código con botón de copia. Las imágenes locales se resuelven desde el hilo abierto o, en el tablero, desde el único hilo activo de la tarea. Si hay varios, abre el plan desde el hilo que contiene la imagen.
- **Seguir** desplaza la lectura al primer bloque modificado. Puedes desactivarlo para revisar otra parte mientras el agente escribe. Los cambios siguen resaltándose.
- **Citar** añade el texto seleccionado al borrador del hilo con la revisión y las líneas del bloque de origen. **Responder** permite añadir un comentario a esa cita. Repite la selección en otros fragmentos y envía el mensaje cuando quieras.
- Puedes marcar y desmarcar **casillas** directamente en lectura. Como cualquier cambio, esto deja el plan pendiente de aceptación.
- **Editar**, arriba a la derecha, abre el editor visual. Escribe en las celdas de las tablas y usa Tab o Mayús+Tab para pasar de una a otra. Los diagramas se editan como código. Los cambios se guardan tras una pausa. **Leer** vuelve al documento renderizado. Si dos ediciones afectan a la misma línea, se conservan las dos versiones para que elijas.

## GitHub

Muestra las issues y PRs de los repositorios de tus proyectos.
- Una issue se convierte en tareas a mano o con un agente que la parte con el MCP.
- Una PR tiene vista de ficheros y diff, y se puede comentar y revisar.
- Un chat lateral responde preguntas sobre la PR en un hilo de revisión.

**CI 3/9** indica que terminaron tres de las nueve comprobaciones que GitHub muestra para el último commit. Incluye los jobs omitidos de la ejecución vigente. Los pasos internos de un job quedan fuera del contador. Si aparecen más jobs, el total crece. Entre fases puede verse solo el reloj.

Dory actualiza el indicador con el relay y consulta GitHub periódicamente aunque no haya webhook. Cada workflow conserva su ejecución más reciente por evento. Al pasar de borrador a lista o reintentar, los jobs anteriores no se suman dos veces. El tick verde indica éxito, la cruz roja indica fallo y el círculo tachado indica cancelación.

## Automatizaciones

Un hilo puede continuar solo cuando termina la CI de su PR, llega un webhook o toca una hora. Consulta [Relay y automatizaciones](automatizaciones.md).

## Skills

Un único catálogo editable para todos los nodos. Cada skill indica en qué nodos y para qué agentes se instala. Cada nodo la escribe en `~/.claude/skills`, `~/.codex/skills`, `~/.config/opencode/skills` o `~/.gemini/config/skills` y publica su estado: sincronizada, pendiente, conflicto o error.

Dory trae sus propias **skills del sistema** (`dory-workflow`, `single-test-run` y `dory-issue`), que explican a los agentes cómo usar Dory. Llevan la etiqueta Sistema, se instalan en todos los nodos sin configurar nada y se actualizan con cada versión de Dory. No se pueden editar: se pueden desactivar para toda la malla o hacer un fork, que es una copia editable y desactiva la original. La original solo se puede volver a activar con el fork desactivado.

Dory nunca pisa una carpeta o un fichero que no escribió (por ejemplo, enlaces simbólicos a otro repositorio). Tampoco pisa una copia editada a mano: lo marca como conflicto. Un conflicto se resuelve desde el estado del nodo en la sección de skills: se ven las copias que bloquean la instalación y se elige **Restaurar la versión de Dory** o **Quedarme con esta versión** (en una skill del sistema, **Hacer fork con esta versión**). Si la skill ya no debe estar en el nodo (desactivada o sin ese nodo como destino) pero su copia se editó a mano, la única opción es retirarla. Los nodos desconectados muestran su último estado conocido, atenuado, y no se pueden resolver hasta que vuelvan. Antes de sustituir nada, Dory mueve las copias del nodo a `<datos>/skill-backups/<fecha>`; de un enlace guarda solo su destino y nunca toca el destino.

## Mantenimiento

En **Nuevo proyecto → Clonar de GitHub**, los repositorios de proyectos en la papelera aparecen como **Archivado**. Al clonar uno o abrir su carpeta local, elige **Restaurar y abrir** para recuperar el proyecto con su historial. Si falta la carpeta, usa la opción de clonar. **Cancelar** deja el proyecto en la papelera.

En **Ajustes → Mantenimiento** está la papelera, común a toda la malla: lo archivado se puede restaurar o eliminar. A los 30 días (configurable) se elimina solo de todos los nodos. Al eliminarse una tarea, a mano o por caducidad, se eliminan también sus hilos, archivados o no, con sus subagentes y laterales. La caducidad espera mientras la tarea tenga un hilo sin archivar, o archivado o usado dentro de ese plazo; al eliminarla a mano no se espera. Los demás hilos se conservan.

Al eliminar un hilo o una tarea, cada nodo borra también las carpetas que solo les pertenecían: imágenes, vídeos, adjuntos y la carpeta temporal del hilo. Dory repasa los restos al arrancar y cada hora, y solo borra los de elementos con marca de borrado. Los worktrees de los hilos eliminados con su tarea se borran si no tienen cambios sin confirmar; sus ramas se conservan. Un worktree conservado al eliminar un hilo suelto no se toca. Las instancias de desarrollo se borran cuando desaparece su worktree.

Cuando un nodo vuelve a conectarse y recibe la marca de borrado, descarta también las ediciones pendientes del elemento eliminado, aunque su reloj vaya adelantado. Solo una nueva creación posterior a la marca permite reutilizar el mismo identificador.

Por cada nodo muestra el espacio de la base de datos, los adjuntos, los modelos de dictado y los worktrees, y permite compactar (con `VACUUM`), borrar los adjuntos de hilos archivados y limpiar los worktrees limpios de ramas fusionadas o tareas cerradas. Ver [ADR-050](adr/adr-050-papelera-y-purga-replicada.md).

## Entornos y uso

- **Entornos:** muestra este nodo y los emparejados, con sus agentes, su versión y si tienen sesión. Desde aquí se inicia sesión o se actualiza un agente en cualquier nodo conectado.
  En **Ajustes → Proveedores**, elige el nodo y pulsa **Instalar** en la ficha del agente. Claude Code y Codex usan sus instaladores oficiales. OpenCode usa el script oficial en Linux y macOS. En Windows x64 y ARM64, Dory descarga el ZIP oficial de GitHub, comprueba su SHA-256 y coloca el ejecutable en `%USERPROFILE%\.opencode\bin` sin requerir Node.js. Dory busca los ejecutables en el PATH y en las carpetas de instalación conocidas.
  Al terminar, Dory vuelve a consultar el nodo. Si falta la sesión, pulsa **Iniciar sesión**. En Codex, abre el enlace e introduce en el navegador el código de dispositivo. Puedes cambiar de ficha y volver para consultar el proceso.
  En OpenCode, selecciona la integración con las flechas y pulsa **Intro** dentro de la ficha. Completa la autorización que solicite el proveedor. Puedes usar **Cancelar** para interrumpir el proceso.
  **Comprobar estado** vuelve a consultar los proveedores del nodo. Si falla la comprobación, pulsa **Reintentar**. Si Dory encuentra el ejecutable pero no consigue leer su versión, **Reparar** vuelve a ejecutar el instalador. Una ruta antigua en el PATH puede seguir teniendo prioridad.
  Para iniciar sesión en Claude Code desde el móvil, elige el nodo, pulsa **Iniciar sesión** en Claude y abre el enlace que aparece. Si Claude muestra un código de autorización, vuelve a Dory, pégalo en **Código de autorización** y pulsa **Confirmar código**. El código se envía al proceso de Claude Code del nodo seleccionado. La tarjeta actualiza el estado cuando el proceso termina.
  Si el token de Claude Code o Codex ha caducado, Dory lo renueva con un solo proceso por cuenta y los turnos nuevos esperan a que termine. Dory no coordina los procesos que abras fuera ni, en macOS, las credenciales que Claude Code guarda en el llavero. Tras cambiar de cuenta en Codex, el siguiente turno de cada hilo abre un proceso nuevo.
- **Uso:** muestra los límites de los proveedores, el historial de tokens y su equivalente a tarifa API. En **Desglose** puedes filtrar por periodo, entorno, proveedor e hilo. La tabla separa entrada, salida y caché y muestra qué porcentaje corresponde a la conversación, las instrucciones, el razonamiento y las herramientas visibles. Abre **Llamadas MCP** para ver qué herramientas intervinieron. En OpenCode, los límites son los de OpenCode Go (5 horas, semanal y mensual) y los tokens salen de su base de datos local (`~/.local/share/opencode/opencode.db`). Sus modelos ofrecen los niveles de razonamiento que declara cada uno.
- Al seleccionar un hilo en **Desglose**, abre un turno para ver el modelo, la entrada, la caché, la salida y el razonamiento registrados en cada llamada. **Cambio de entrada** compara el contexto total con la llamada anterior del mismo turno cuando ambas son del agente principal y usan el mismo modelo. Una subida indica que se procesó más contexto y puede incluir varias fuentes.
- El desglose toma los contadores que informa el proveedor y estima su reparto a partir del contenido visible para Dory. El historial previo, los esquemas de herramientas y las instrucciones internas pueden quedar en **Contexto sin atribuir**. El coste equivalente usa las tarifas API de referencia de los modelos conocidos y la tarifa de escritura de caché de corta duración. La cobertura indica qué proporción de tokens tiene una tarifa aplicable.
- El desglose empieza con los turnos nuevos que registren contadores. Cada entorno guarda los suyos en su base local. Las pestañas históricas **Tokens** y **Coste** siguen leyendo los registros de los arneses.

## Antigravity

En **Entornos**, instala Antigravity en el nodo donde quieras usarlo. Pulsa **Iniciar sesión**, abre el enlace de Google y pega el código de autorización si se solicita. También puedes iniciar sesión en el nodo con `agy acp --login`.

Elige Antigravity al crear un hilo. Los modelos disponibles dependen de la cuenta y de la versión de la CLI. La conversación se reanuda en el mismo nodo tras reiniciar Dory. Las sesiones guardadas por la CLI aparecen en **Hilos**, donde puedes abrirlas e importarlas.

Con acceso restringido, Dory aprueba las solicitudes de edición dentro del worktree. Con acceso completo, aprueba las solicitudes de permiso del arnés. La página **Uso** incluye los tokens guardados en el nodo y las cuotas de la cuenta de Antigravity por grupo de modelos. Dory consulta los saldos con la sesión de `agy` cada 10 minutos y conserva la última lectura en el nodo. En Linux, accede a Secret Service con `secret-tool` si `agy` guarda allí la sesión.

## Recargas y créditos

En el panel rápido y en **Uso → Límites**, pulsa **Actualizar** para volver a consultar los proveedores sin esperar al siguiente sondeo. En el panel rápido, el billete junto al nombre aparece solo si hay recargas disponibles. Indica el total y se vuelve ámbar si alguna caduca en las próximas 72 horas. Pulsa el billete para ver las recargas. En **Uso → Límites** verás el saldo, el gasto y las tarjetas con sus fechas cuando el proveedor los comunique.

En Codex, **Canjear** pide confirmación y consume la recarga elegida si la cuenta sigue siendo la misma y el proveedor la admite. Después se actualizan los límites. El saldo de créditos de Codex o Antigravity permite consultar el uso adicional disponible. En Claude Code, el gasto y el tope mensual son importes distintos del saldo.

En **Ajustes → Avisos**, configura **Recarga de cuota próxima a caducar**. La bandeja recibe un aviso al quedar 72 horas o menos y el último al quedar una hora o menos. Si se detecta por primera vez durante la última hora, solo se envía el último. Hace falta que un nodo conectado pueda consultar la cuenta y que el proveedor comunique el vencimiento.

## Avisos

La bandeja de avisos (icono de bandeja, junto a la campana) guarda cada aviso con su estado leído o sin leer y un contador. Es la misma en todos los dispositivos: leer un aviso en uno lo marca leído en todos. Los avisos leídos se borran a los 30 días; los no leídos se conservan.

Eventos que generan aviso: el agente terminó, el agente falló, un agente te necesita, plan listo para revisar, plan aceptado (tarea lista para implementar) y tarea lista para mergear (pasa a la columna *Para fusionar*, sin tener en cuenta el CI).

En **Automático**, Dory reúne durante 2,5 segundos las respuestas de los dispositivos conectados y elige uno por aviso. Da prioridad al que has usado más recientemente. Puedes enviar desde el móvil y recibir la respuesta en el portátil si has vuelto a trabajar allí. El nodo donde corre el hilo y el servidor al que se conecta Android pueden ser distintos.

- Recuperar el foco por sí solo no cuenta como interacción. Si Dory tiene el foco y puede identificar la respuesta o la pregunta concreta en pantalla al final del hilo, basta con el contenido del chat. Si estás en otra vista, leyendo más arriba o falta esa confirmación, aparece un aviso dentro de la app.
- Si trabajas en otra aplicación, la app de escritorio puede avisarte por el sistema incluso minimizada u oculta en la bandeja. Cuenta la actividad del ordenador durante los últimos cinco minutos. Un servidor sin interfaz solo coordina. En el navegador, Dory solo puede medir tu actividad en la propia página.
- Si no hay una interfaz activa, tiene prioridad el servicio de Android, seguido de un navegador suscrito a Web Push. Si ninguno está disponible, queda el aviso en la bandeja. Los avisos automáticos de más de dos minutos no vuelven a sonar al reconectar.

Mostrar el aviso silencia las demás copias y lo deja pendiente. Abrirlo o ver el resultado en el chat activo sincroniza la lectura y permite retirar la notificación de Android. Leer una pregunta no la responde. Cuando se resuelve, el nodo del hilo retira su aviso reciente sin afectar a las demás preguntas. La detección de bloqueo e inactividad depende del sistema operativo. Las desconexiones y las versiones antiguas pueden producir duplicados. Para usar la coordinación, actualiza los nodos, la app de escritorio y Android.

En **Ajustes → Avisos** eliges para cada tipo de evento: Automático, Siempre push (también con foco), Solo en la app (nunca push) o Desactivado (no genera aviso). El ajuste es común a toda la malla.

La app de Android no usa Web Push ni servicios de Google. Igual que Gotify, mantiene un servicio en primer plano conectado al flujo de eventos de un nodo emparejado (prueba los nodos guardados por turnos) y publica los avisos que le corresponden aunque la ventana esté cerrada. El servicio deja fija la notificación «Dory conectado a la malla», que puedes silenciar desde los ajustes del canal. Arranca al abrir la app, al guardar nodos y al encender el móvil. Si el móvil no alcanza ningún nodo (fuera de la red local y sin Tailscale), reintenta cada vez más espaciado hasta que vuelve a tener conexión.

## Apariencia

En **Ajustes → Navegador** eliges, por nodo, si los agentes pueden usar el navegador del hilo (activado por defecto) y el buscador de la barra de direcciones: lo que no sea una dirección se busca con él. En la app de escritorio puedes copiar las sesiones de tu navegador al navegador lateral; los agentes en segundo plano nunca las reciben (ADR-045).

En **Ajustes → Apariencia**, la escala de la interfaz va del 75% al 200%. También cambia con Ctrl + y Ctrl − (Cmd en macOS) y vuelve al 100% con Ctrl 0. Se guarda en cada navegador o app de escritorio.

En la misma sección eliges la **fuente de la interfaz** y la **fuente de la terminal** entre las instaladas en ese equipo (la de la terminal, solo de ancho fijo). La de la terminal se usa también en el código, los diffs, el editor y las rutas; toda la app usa solo esas dos. Los tamaños sí son independientes: el de la terminal solo cambia la terminal. La interfaz usa por defecto San Francisco, la del sistema, en Mac, iPhone y iPad, e Inter en el resto; Inter viene incluida en Dory, no hace falta instalarla y también se puede elegir en Mac. La elegida va la primera de una pila que conserva las predeterminadas detrás: si falta o no tiene un símbolo, se usa la siguiente (interfaz: San Francisco en Apple, Inter, la del sistema; terminal: Nerd Fonts, luego la monoespaciada del sistema) y al final la genérica. Para ver los iconos de la terminal conviene una Nerd Font. Se guarda en cada navegador o app de escritorio. A la derecha de cada selector está su tamaño en px (interfaz 16, terminal 13 por defecto), con un botón para restablecerlo; el de la interfaz se combina con la escala.

## Atajos

En **Ajustes → Atajos** puedes consultar y cambiar las combinaciones, cancelar la captura con Escape o restaurar los valores originales. El ajuste de dictado anterior se conserva. Los atajos solo actúan con Dory enfocado y algunos dependen de la vista. El navegador o el sistema pueden interceptar combinaciones, incluido Ctrl+N; puedes elegir otra. En macOS se usa Cmd en lugar de Ctrl para los valores iniciales, salvo el dictado existente.

| Acción | Combinación inicial |
|---|---|
| Nuevo hilo | Ctrl+N |
| Buscar hilos (abre la paleta en Hilos) | Ctrl+Mayús+F |
| Paleta de comandos | Ctrl+K |
| Modelo | Ctrl+Mayús+M |
| Modo plan o planificar conversación | Ctrl+Mayús+P |
| Rama | Ctrl+Mayús+B |
| Proyecto | Ctrl+Mayús+O |
| Navegación principal | Ctrl+Mayús+L |
| Lista de hilos | Ctrl+Mayús+H |
| Panel lateral | Ctrl+Mayús+J |
| Dictado | Ctrl+D |

La paleta es el único buscador de la aplicación: se abre también con el botón ⌘ de la barra lateral, que en el móvil es una lupa. Sin escribir nada muestra los últimos hilos y las acciones. Al escribir encuentra:

- **Hilos**, activos y archivados, por su título, proyecto, repositorio o rama.
- **Tareas**, también por su descripción.
- **Proyectos**, **automatizaciones**, **artefactos** y **entornos**.
- **Pull requests** e **issues** de los repositorios seguidos, por su título o su número (`#123`).
- **Ajustes**, con cada una de sus opciones, **skills**, **conectores** y **memorias**.
- **Acciones**: crear un hilo, una idea, un artefacto, una automatización o un proyecto, cambiar el tema e ir a cualquier sección. Con un hilo abierto, también renombrarlo, fijarlo, archivarlo o detener su turno.

Con ↑ y ↓ eliges un resultado, con Enter lo abres y con ← y → cambias de categoría. Tab abre un hilo nuevo con lo que hayas escrito, sin enviarlo; si ya tenías un borrador, lo añade al final.

Lo que Dory ya tiene cargado aparece mientras escribes. Las tareas que lo mencionan en su descripción y el resto de GitHub llegan después, debajo. GitHub limita las búsquedas por minuto: si alguna falla, la paleta lo indica.

Cambiar de vista desde la paleta conserva los borradores de los hilos. Solo la caja de mensaje de un artefacto no guarda el suyo: si tiene texto, Dory pregunta antes de salir.


## Capitanes

Un **capitán** es un hilo normal promovido a coordinador de varios hilos (su **tripulación**), útil para trabajo que abarca varios hilos, proyectos o nodos desde una única conversación.

### Crear, promover y gestionar tripulación

- **Crear o promover:** escribe `/captain` en un hilo nuevo o existente, elige **Nuevo capitán** en la paleta (`Ctrl+K`) o usa **Convertir en capitán** en el menú contextual del hilo.
- **Asignar hilos existentes:** en escritorio puedes arrastrar un hilo independiente sobre la fila de un capitán en la barra lateral, o usar **Mover a capitán** desde el menú contextual del hilo. En escritorio y móvil también puedes añadir hilos con **Asignar hilo** dentro de la pestaña **Tripulación** del panel lateral.
- **Liberar o degradar:** desde un hilo gestionado puedes pulsar **Sacar** (en su barra superior) o **Sacar del capitán** en su menú. Al elegir **Quitar rol de capitán**, todos los hilos asignados vuelven a la barra lateral.

### Conversación limpia, peticiones y panel Tripulación

- **Barra lateral:** los hilos gestionados por un capitán se ocultan de la lista raíz y agregan su estado («Te necesita», «En curso») y contadores al capitán, que muestra su línea de estado bajo el título.
- **Conversación limpia:** el chat del capitán muestra por defecto tus mensajes, las respuestas explícitas del capitán (`captain_message_user`) y los avisos de rol. Puedes alternar **Actividad interna** en la barra superior para inspeccionar razonamientos, herramientas y avisos de tripulación.
- **Peticiones inline:** cuando un hilo de la tripulación hace una pregunta o solicita un secreto que requiere tu decisión, aparece como tarjeta justo encima del compositor del capitán para responder sin cambiar de hilo.
- **Pestaña Tripulación:** accesible desde la barra del capitán o desde el panel lateral (escritorio y móvil), permite alternar entre **Hilos** e **Instrucciones**:
  - **Hilos:** agrupa la tripulación por estado (**Te necesita**, **En curso**, **En espera** y **Archivados**) y permite abrir cualquier hilo en el panel lateral, detenerlo, sacarlo o archivarlo.
  - **Instrucciones:** edita las **instrucciones del capitán** (reglas exclusivas para ese coordinador) y las **instrucciones del equipo (tripulación)**, que se heredan automáticamente en todos los hilos del equipo y en sus subagentes.
