# Guía de diseño de Dory

Reglas para la interfaz de `web/`. Léela antes de crear o cambiar una vista. Si una vista antigua no la cumple, manda la guía: no copies su estilo. Si necesitas algo que no está aquí, pregunta antes de inventarlo.

La referencia de acabado es el panel de detalles del hilo (`features/thread/thread-info.tsx`).

## Cómo cambia esta guía

La guía recoge el gusto actual del usuario y cambia con él. Mantenerla al día es parte de cualquier cambio de interfaz.

- **Si el usuario pide algo distinto de la guía, manda el usuario.** Hazlo y no uses la guía para negarte.
- **Cuando acepte un cambio que sirva para más sitios, actualiza la guía** en la misma rama, sin pedir permiso. Vale también cuando rechaza algo: anota qué no usar.
- **No la cambies por tu cuenta.** Una propuesta tuya o una prueba que aún no ha aceptado no es una regla.
- **Si no está claro** si es una regla general o una excepción de esa vista, pregúntalo.
- **Sustituye la regla antigua**, no añadas otra que la contradiga. Escribe la regla concreta, con su componente, medida o ejemplo, y sin historial: para eso está git.
- **Al terminar, di qué regla has cambiado** y qué otras vistas dejan de cumplirla. No las cambies sin que lo pida.

## Principios

1. **Una pieza, un aspecto.** Usa los componentes comunes. No rehagas a mano uno que ya existe ni cambies sus colores, esquinas o altura con `className`.
2. **Sin adornos.** Nada de degradados, recuadros alrededor de iconos ni cajas dentro de cajas.
3. **Compacto.** Una línea si cabe. No repitas un dato que ya se ve en la misma vista.
4. **Alineación exacta.** Iconos, textos, contadores y flechas centrados entre sí. Las filas de una lista tienen la misma altura y los mismos márgenes.
5. **El color informa.** Gris por defecto. El color es para la acción principal, la selección y los estados.

## Componentes

Están en `web/src/components/ui.tsx`, salvo que se indique otro archivo.

| Necesitas | Usa | No uses |
|---|---|---|
| Acción con texto | `Button` | `<button>` con estilos propios |
| Acción con solo un icono | clase `iconButton`, con `title` y `aria-label` | Un `Button` sin texto |
| Enlace con aspecto de botón | clase `pill` | |
| Elegir entre pocas opciones fijas | `Segmented` | Grupos de botones o pastillas |
| Elegir entre muchas opciones | `Select` | `<select>` nativo |
| Activar o desactivar al momento | `Switch` | Casillas o botones «Activar» |
| Elegir un valor en un rango | `Slider` | `<input type="range">` con estilos propios |
| Agrupar filas de ajustes | `SettingGroup` y `SettingRow` | Tarjetas o filas de ajustes a mano |
| Marcar en un formulario o una lista | `<input type="checkbox">` con `accent-accent` | `Switch` |
| Campo de texto | `Input`, `Textarea`, `Label` | |
| Buscar | `SearchInput` | Lupa e `Input` a mano |
| Título de página | `PageHeader` | `<h1>` suelto |
| Buscador y filtros de una página | `FilterBar` | |
| Bloque de contenido | `Card` | |
| Estado con texto | `StatusPill` | |
| Etiqueta neutra | `Badge` | |
| Lista vacía o cargando | `Notice` | «Cargando…» suelto |
| Error | `ErrorText` | |
| Ventana | `Modal` | |
| Panel de selección en el móvil | `Sheet` (`components/sheet.tsx`) | |
| Confirmar | `askConfirm` (`components/confirm.tsx`) | `window.confirm`, `alert` |
| Pedir un texto | `askPrompt` (`components/confirm.tsx`) | `window.prompt` |
| Menú de acciones | `ContextMenu` (`components/context-menu.tsx`) | Un menú nuevo |
| Menú de un archivo o una imagen | `useFileMenu` (`components/file-menu.tsx`) | Acciones propias en cada vista |
| Ampliar una imagen | `ImageLightbox` (`components/image-lightbox.tsx`) | `VisualLightbox`, que es para diagramas y páginas |
| Caja de cualquier pop-up | clase `popup` (`index.css`), con filas `popupRow` y `popupOption` (`ui.tsx`) | Fondo, borde, esquinas y sombra a mano |
| Ayuda al pasar el ratón | atributo `title`: `TooltipHost` lo dibuja | Otro tooltip |
| Icono | `Icon` (`components/icon.tsx`) con Phosphor | SVG a mano |

## Estructura de una página

```text
Título  subtítulo                         [Acción principal]
[Opciones fijas] [Buscar…                        ] [Select]
Contenido
```

1. **Cabecera:** `PageHeader` con el título y, a la derecha, las acciones. Solo hay una acción principal por página.
2. **Filtros:** `FilterBar` debajo del título, en una sola línea si cabe y siempre en este orden: opciones fijas, buscador y desplegables. No lleva caja, fondo ni línea divisoria. Todos sus controles tienen la misma altura. Si la página no tiene filtros, no hay fila.
3. **Contenido:** tarjetas o lista, con `space-y-4` entre bloques.

Artefactos es el modelo.

Elige el control de cada filtro por sus opciones, no por el hueco disponible:

- **`Segmented`:** hasta 4 opciones que no van a crecer, como Abiertas, Cerradas y Todas.
- **`Select`:** 5 o más opciones, o una lista que puede crecer, como proyectos o tipos de artefacto.

En Ajustes, las opciones se agrupan en bloques con `SettingGroup` (con `action` opcional junto al título) y cada opción es una fila `SettingRow` con título y ayuda a la izquierda y el control a la derecha. Para restablecer un valor dentro de una fila, usa un botón compacto de 24 px (`size-6`) con el icono `ArrowCounterClockwise` de 14 px (`size-3.5`), oculto con `disabled:invisible` cuando coincide con el valor por defecto. Cuando un ajuste difiere entre nodos, `NodeDiff` / `ValueDiff` muestra un icono de aviso ámbar (`Warning` relleno) con un `HoverCard` titulado «Difiere entre nodos» y una rejilla de dos columnas (nombre del nodo y valor).

**Pantalla completa:** la vista ocupa toda su sección, al lado de la barra lateral, y crece o encoge con ella al abrirla o plegarla. Forma parte de la página (`full-section` en `index.css`): sin fondo oscurecido, márgenes, sombra ni medidas fijas de la barra lateral, y nunca la tapa. En el móvil, donde la barra es un cajón, ocupa toda la pantalla. En un hilo, el único botón de pantalla completa es el del panel lateral, que amplía la pestaña que tenga delante; lo que va dentro (artefactos, cambios) no lleva el suyo. Al ampliar, la fila de pestañas se pliega en un solo botón a la izquierda (`PanelSwitcher`) con el icono, el nombre y una flecha de la que está delante, que despliega las abiertas y «Abrir una pestaña»; es la misma barra para todas las pestañas, y el botón para salir queda a la derecha, en el mismo sitio. Pasar del panel a pantalla completa no es cambiar de vista: el panel crece sobre el chat, que no se mueve debajo, y encoge igual al salir; lo que tiene dentro sigue montado, sin recargarse ni perder la posición. Cambiar de pestaña desde ahí mantiene la pantalla completa. Cada fila del desplegable lleva su «X» para cerrarla. Ampliar una imagen o un diagrama es otra cosa: abre un visor encima.

**Artefactos a pantalla completa.** Los documentos, PDF, pizarras y apps de React comparten `ArtifactScreen`, con la cabecera, el menú y la caja flotante. Es el mismo componente en Artefactos, en el panel de un hilo y al ampliarlo: lo que cambie en la vista se cambia ahí, y cada sitio solo le dice lo que tiene de distinto. En un hilo, cada artefacto abierto tiene su pestaña, con su título y el icono y color de su tipo; «Artefactos» es la lista, que se convierte en el que se elige. El título no se repite en la cabecera: en el panel, esa fila lleva a la izquierda la flecha para volver a la lista y a la derecha las herramientas. El nombre se cambia desde el menú `⋯` o con doble clic en la pestaña. Al ampliar, esa fila se pliega y todo queda en la del panel: la flecha, `PanelSwitcher` como título y, a la derecha, el proyecto y `⋯`; la píldora de comentar se abre en la caja flotante. `Esc` vuelve al panel si no hay nada abierto ni se está escribiendo. Cada tipo aporta su contenido y sus herramientas. La caja usa `ArtifactComposer` tanto para empezar un hilo como para continuar uno. Donde el artefacto tapa el chat, la caja es la misma en todos los tamaños y tiene dos capas. La de delante es lo básico para escribir, en una línea: «+», campo, modelo, dictado y enviar; si es estrecha, al escribir el campo pasa a su propia línea. Detrás asoma una lengüeta con lo que rodea al mensaje: a la izquierda, el hilo al que va el mensaje, que desde Artefactos se puede cambiar (el título del artefacto ya está arriba y no se repite); a la derecha, comentar y la última respuesta (`ChatText`). Lo que hace el agente aparece junto a esos botones y, en el móvil, en el sitio del hilo. La respuesta se despliega hacia arriba desde la lengüeta, con el texto a 13 px, y sus botones se quedan en el mismo sitio. No metas ahí más botones ni escondas esos dentro de «+». En una ventana estrecha (menos de 1024 px) el panel también tapa el chat, así que lleva esta caja sin necesidad de ampliar. Con el chat al lado, los mensajes se escriben en él: el artefacto solo lleva una píldora (`ArtifactSidePill`) con «Comentar» y lo propio de su tipo, como «Preguntar» en los PDF. Nunca hay a la vez dos sitios para escribir al mismo hilo. El bocadillo redondo (`ChatCircle`) activa el modo de comentario y se rellena mientras está activo. Ver la respuesta, marcar una zona y comentar son funciones básicas de todos los tipos, también en el panel lateral; el visor y la caja las comparten con `ArtifactActionScope`. El icono y el cuadro de comentario son siempre los mismos, pero cada tipo selecciona lo que mejor le va: bloques en los documentos (`useBlockSelection`, compartido con los planes), trazos en la pizarra y una zona con captura en los PDF y las apps. Un comentario añadido al mensaje y sin enviar sigue marcado en el artefacto: el marco morado de la selección pasa a gris (`QuoteMarks`), sigue al contenido al desplazarlo y lleva en el borde un bocadillo redondo que abre el comentario para cambiarlo o quitarlo. El mismo cuadro se abre al pulsar la cita en la caja de mensaje. Solo el bocadillo recibe clics, así que el marco no estorba a lo que hay debajo. El marco desaparece al quitar la cita o enviar el mensaje. Con ratón, el modo de comentario sigue activo después de añadir, para marcar varias partes seguidas. Las acciones propias de un tipo, como explicar y resumir un PDF, solo aparecen en ese tipo. El modelo queda a la izquierda del dictado. Agrupa las opciones secundarias en desplegables con nombres claros y deja el entorno dentro de «+». El espacio alrededor de la caja es transparente.

## Color

Cada color claro lleva su pareja oscura. Todos los colores se definen en `web/src/index.css` y las vistas usan solo sus nombres.

| Uso | Claro | Oscuro |
|---|---|---|
| Barra lateral y marco | `white` | `frame` (`#04060b`) |
| Fondo de la página | `slate-50` | `canvas` (`#07090d`) |
| Tarjeta, ventana | `white` | `surface` (`#0e1116`) |
| Pop-up | `white` | `surface` con borde `border-strong`, dentro de `popup` |
| Hover, selección neutra | `slate-100` | `raised` (`#151920`) |
| Opción seleccionada en selectores | `accent-subtle` + texto `accent-text` (`font-medium`) | `accent-subtle` + texto `white` (`font-medium`) |
| Texto principal | `slate-900` | `text` (`#e9ebef`) |
| Texto secundario | `slate-600` | `text-secondary` (`#c4c8d0`) |
| Texto de apoyo, iconos | `slate-500` | `muted` (`#a8adb8`) |
| Borde de tarjetas y separadores | `slate-200` | `border` (`#171b23`) |
| Borde de campos y botones secundarios | `slate-300` | `border-strong` (`#343b48`) |
| Acción principal y mensaje enviado en oscuro, con texto blanco | `accent` (`#525fc4`) | `accent` (`#2b3750`) |
| Interruptor activo, puntos, contornos, barras y filas teñidas | `accent-mark` (`#525fc4`) | `accent-mark` (`#7384a8`) |

- **Tema oscuro:** negro con un toque de azul medianoche, casi monocromo. El acento y los azules de la interfaz (`info`, `ref-file`) van apagados, nunca eléctricos ni celestes. Los colores que elige el usuario (`tint-*`) no se apagan: cada uno se distingue de los demás y del gris. Así el color que destaca es el de los estados.
- **Barra lateral en oscuro:** es un punto más oscura que la página y usa sus propios grises azulados (clase `sidebar-tones` de `index.css`). El índice de los Ajustes la sigue. Dentro de ella se usan los nombres de siempre.
- **`accent` o `accent-mark`:** `accent` solo rellena algo con texto blanco encima. Todo lo fino o sin texto usa `accent-mark`, porque en oscuro `accent` se pierde sobre el fondo. En oscuro no hay botones ni opciones elegidas en blanco.
- **Un significado, un color.** Estos nombres cambian solos entre claro y oscuro, sin pareja `dark:`. Cada uno tiene su relleno o punto (`info`), texto (`info-text`), fondo suave (`info-subtle`) y borde (`info-border`):
  - `accent`: selección, enlaces y acciones. `info`: en curso e información. `success`: correcto. `warning`: requiere atención. `danger`: error. `merged`: mergeado.
  - `artifact-*`: tipo de artefacto. Cada tipo tiene siempre el mismo icono y color, en toda la interfaz (`components/artifact-kind.tsx`): documento `FileText` azul, PDF `FilePdf` rojo, pizarra `PaintBrush` amarilla y app de React `Atom` violeta. En las tarjetas, el icono va sobre un cuadro suave de su color (`ArtifactTile`).
  - `mark` y `mark-strong`: texto encontrado. `chart-*`: series de las gráficas. `tint-*`: color que elige el usuario para proyectos y grupos, y tipos de referencia. `ref-file`: enlaces a ficheros.
- No uses colores de Tailwind (`blue`, `red`, `amber`, `zinc`…) ni hexadecimales en las vistas; de la paleta de Tailwind solo vale `slate`, para el tema claro. Si falta un color, defínelo en `index.css`. También salen de ahí la sintaxis del editor (`--dory-syntax-*`), la terminal (`--dory-ansi-*`) y los diagramas y gráficos (`--dory-visual-*` y `--dory-series-*`). Lo que no lee variables (canvas, Mermaid, Vega, xterm, cursores SVG) pide el color con `paletteColor()` de `web/src/lib/palette.ts`. Solo quedan fuera los iconos y logos en SVG, los identificadores de color guardados en el servidor, el fondo blanco guardado en las pizarras y el fondo inicial de `index.html`, que se pinta antes de cargar la hoja.
- En cajas que son oscuras también en el tema claro, como las etiquetas al pasar el ratón, añade la clase `on-dark`: los colores de estado toman su tono oscuro.
- El hilo abierto en la barra lateral se marca con `slate-200` / `hover`, que en oscuro es un gris ligeramente azulado, nunca con `accent-subtle`.
- **Lista de hilos:** todo el texto cumple WCAG AAA (≥ 7:1) sobre el fondo de su tarjeta, también al pasar el ratón y en el hilo abierto. La clase `contrast-aaa` (`index.css`) aclara `muted`, `danger-text` y `merged-text` (tema oscuro) y oscurece `slate-500` (tema claro) cuando la tarjeta tiene fondo. Los hilos sin conexión, desactivados, quedan fuera.
- **Colores vivos, no pastel:** los textos de estado y los `tint-*` llevan la saturación más alta que permite su contraste (≥ 7:1 sobre página y superficies). Para ganar contraste, sube la luz solo lo justo.
- No bajes la opacidad de `muted` (nada de `dark:text-muted/75`): úsalo directo para mantener contraste WCAG AA (≥ 4.5:1).
- No uses `text-white` en bloques de lectura ni encabezados de Markdown (solo sobre fondos de acento como botones o burbujas de mensaje enviado); usa `text`.
- En modo claro, el mínimo para texto legible es `slate-500` (no uses `slate-400`).
- **Estados:** azul en curso, ámbar requiere atención, verde correcto, rojo error, gris sin actividad.
- **Estados de Pull Request y CI:**
  - **PR:** verde (`text-success-text`, `GitPullRequest`) solo cuando está lista para mergear (sin conflictos, sin aprobaciones pendientes ni cambios solicitados, y con CI pasada o sin CI); ámbar (`text-warning-text`, `GitPullRequest`) si está abierta pero falta CI o revisión; rojo (`text-danger-text`) en conflictos (`GitPullRequest`) o cerrada (`GitPullRequestClosed`); morado (`text-merged-text`, `GitMerge`) si está mergeada; gris (`text-slate-500 dark:text-muted`, `GitPullRequestDraft`) en borrador.
  - **CI (`CIIndicator`):** `Spinner` girando en ámbar (`text-warning-text`) en curso, `CheckCircle` verde completada, `Prohibit` ámbar cancelada, `XCircle` rojo con error, `MinusCircle` gris omitida. Por defecto muestra solo el icono (progreso en tooltip); en el panel de detalles del hilo (`ThreadPull`) muestra icono + contador (`3/4`, sin la palabra «CI») cuando hay comprobaciones.
- **Opciones seleccionadas en selectores (`Select`, `Chip`, `ModelPicker`):** mismo color en escritorio y móvil (`optionSelected` en `ui.tsx`), con icono `Check` y sin bordeado ni anillo (`ring`) alrededor de la opción.
- El verde solo rellena un botón en «Merge». El rojo solo lo rellena al confirmar una acción peligrosa.

## Medidas

| | Valor |
|---|---|
| Título de página | 20 px, `text-xl font-bold` |
| Título de sección o ventana | 16 px, `text-base font-semibold` |
| Texto y controles | 14 px, `text-sm` |
| Datos secundarios | 12 px, `text-xs` |
| Mínimo, solo contadores y etiquetas | 11 px, `text-[0.6875rem]` |
| Alto de los controles | 32 px; 24 px dentro de una fila; 44 px en móvil |
| Iconos | 16 px; 14 px junto a texto pequeño; 20 px en la navegación |
| Esquinas de controles | 6 px, `rounded-md` |
| Esquinas de tarjetas y de filas de un pop-up | 8 px, `rounded-lg` |
| Esquinas de ventanas y pop-ups | 12 px, `rounded-xl` |
| Círculo completo | Puntos, contadores, pastillas de estado e interruptores |

- Usa `rem`, nunca `px`, en textos y tamaños: la escala de la interfaz depende de ello.
- Solo hay dos fuentes, las que el usuario elige en Ajustes → Apariencia: la de la interfaz (`font-sans`) y la de la terminal (`font-mono`). Nada fija otra familia ni lleva su propia pila de reserva: en CSS se usan `var(--font-sans)` y `var(--font-mono)`, y lo que no lee variables (diagramas, gráficos, terminales) toma la pila de `web/src/lib/fonts.ts`.
- Fuente de la interfaz (`font-sans`, la de por defecto): San Francisco en Mac, iPhone y iPad; Inter, incluida en Dory, en el resto. Lleva todo lo que no sea de terminal, también nombres (ramas, repositorios, skills), versiones, contadores, porcentajes y atajos. Las cifras que se alinean o cambian usan `tabular-nums`, no `font-mono`.
- Fuente de la terminal (`font-mono`): solo para la terminal, código, diffs, salida de órdenes, órdenes, rutas, URLs, claves, identificadores y códigos.
- Pesos: normal, `medium` para controles y `semibold` para títulos. `bold` solo en el título de página.
- Sin títulos de sección en mayúsculas.
- **Sombras:** solo en lo que flota. La de `popup` en pop-ups y `shadow-xl` en ventanas.
- **Barras de desplazamiento:** una línea redondeada de 3 px, sin carril ni flechas, tenue en reposo y más clara bajo el ratón. Es igual en toda la aplicación, también en la terminal (`index.css`): no la cambies en una vista. En el móvil no hay.
- **Borde de lo que flota:** en oscuro, ventanas, paneles del móvil y avisos emergentes llevan `border-strong`, como los pop-ups. Sin él se funden con el fondo.

## Pop-ups

Todo lo que se abre desde un botón y flota (menús, selectores, avisos, detalles) usa la clase `popup`. En oscuro tiene el fondo de una tarjeta, con borde visible y una sola sombra, para que se reconozca como pop-up en cualquier sitio, también al abrirse desde la barra lateral. Dentro de él, `border` y `accent-subtle` ya suben un escalón: usa los de siempre.

- **Listas:** `p-1` y filas de 32 px con icono de 16 (`popupRow`). Los que salen de la barra lateral llevan filas de 40 px con icono de 24, como sus secciones.
- **Opción elegida:** fondo del acento suave (`popupOption`) y `Check` a la derecha.
- **Partes:** el buscador o el título arriba y las acciones como «Nuevo proyecto» abajo, separados por una línea. El filtro de proyecto, que se abre hacia arriba, va al revés: el buscador queda abajo, junto a su campo.
- **Elegir proyecto:** para decir en qué proyecto se crea algo se usa siempre `ProjectChip`, con «Sin proyecto» y «Nuevo proyecto» al principio de la lista. Para filtrar se usa `ProjectSwitcher`, con «Nuevo proyecto» arriba y «Todos los proyectos» al principio de la lista. En los dos, el proyecto recién creado queda elegido.
- **Posición:** `useAnchor` (`lib/anchor.ts`), nunca a mano. `at` dice dónde va, y moverlo es cambiar ese valor:
  - Sobre el botón que lo abre: `top`, `bottom`, `left` o `right`, centrado, o con hacia dónde crece (`bottom-right`, `top-left`, `right-down`, `left-up`…).
  - Sobre una zona: `main` (la vista central) o `thread` (la conversación), más la esquina, como `main bottom-left`. Una zona nueva es un elemento con `data-area`.
  - Si no cabe, pasa solo al lado contrario, se desplaza para no salirse o limita su alto.
- **Barra lateral:** «Más» se abre a la derecha de su botón (`right-down`). Avisos y Límites de uso, encima del suyo y hacia la derecha (`top-right`). El filtro de proyecto continúa su campo hacia arriba (`top-right`) y, con la barra plegada, se abre a la derecha (`right-up`).
- **No lo usan:** etiquetas al pasar el ratón, ventanas, avisos emergentes, barras y píldoras flotantes, ni los paneles (`Sheet`) del móvil.

## Botones

| Variante | Cuándo |
|---|---|
| `default` | La acción principal, con `accent`: lavanda en claro y azul medianoche en oscuro |
| `ghost` | Las demás acciones, con borde visible |
| `bare` | Cancelar y acciones discretas dentro de una fila |
| `danger` | Abre una acción peligrosa |
| `destructive` | La confirma dentro del diálogo |
| `merge` | Solo «Mergear»: es el único botón verde |

- Los botones de acción llevan **solo texto** o **solo icono** (`iconButton`). No pongas iconos junto al texto en botones de acción, y nunca a la derecha del texto.

## Confirmaciones

- Confirma solo lo que borra, detiene trabajo o no se puede deshacer fácilmente.
- Escribe una pregunta corta y, después, la consecuencia: `askConfirm("¿Archivar el hilo? Se borra su worktree.", "Archivar")`. La pregunta queda como título.
- El botón repite el verbo de la pregunta, nunca «Aceptar».
- Si la acción no es peligrosa, pasa `false` como tercer argumento.

## Iconos

- Usa `Icon` sin indicar `weight`: ya elige el trazo de cada icono.
- Grises, salvo que indiquen un estado. Sin recuadro ni fondo.
- El mismo concepto lleva siempre el mismo icono.
- **Puntos de estado sobre iconos (`IconDot`):** en iconos grandes con espacio alrededor (como la barra lateral principal), colócalo arriba a la derecha con separación (`placement="spacious"`, `-right-0.5 -top-0.5`, `size-2`) y un bordeado del color de la superficie (`ring-2 ring-white dark:ring-surface`). En iconos pequeños o ajustados, superpuesto en la esquina (`placement="compact"`).

## Interacción y movimiento

- El fondo al pasar el ratón cambia al instante, sin transición.
- Las acciones secundarias de una fila aparecen al pasar el ratón sin mover el contenido: reserva su hueco.
- Anima solo lo que se despliega, se mueve o aparece, entre 150 y 200 ms, y respeta `prefers-reduced-motion`.
- **Desplegables:** anima la expansión solo cuando hay contenido por encima y por debajo, como en los grupos de hilos. Si la sección está al final y no empuja nada, como «Archivados», su contenido aparece y desaparece de golpe; el icono sí gira, y lo hace nada más hacer clic.
- Nada debe saltar al cargar: reserva la altura.
- **Arrastrar y soltar:** al soltar, lo arrastrado va desde la mano hasta su sitio, nunca desde donde estaba antes de cogerlo; lo demás sigue desde donde lo dejó la vista previa. Vale también al cancelar. En la lista de hilos lo hace `drag-flight.ts`.
- **Barra lateral (ordenador):** abierta o plegada, está igual en todas las secciones; cambiar de sección no la mueve. No guardes un estado por sección.
- **Ventanas (`Modal`) y pop-ups:** mantén un tamaño fijo entre pasos o vistas para que los botones no se muevan bajo el ratón. Si un pop-up necesita cambiar de tamaño, hazlo de forma animada (150–200 ms).
- Los campos marcan el foco oscureciendo el borde. Los demás controles muestran el contorno del acento con el teclado.

## Móvil

- **Barra lateral:** es la misma del ordenador (`ThreadList`), sin versión propia para el móvil. Está oculta y se abre encima de la página con el botón flotante de arriba a la izquierda (círculo con la clase `popup` e icono `List`) o deslizando hacia la derecha; ocupa todo el ancho de la pantalla. Se cierra con el mismo icono `List`, a la derecha del buscador, deslizando hacia la izquierda o al elegir algo que cambia de página.
- **Un solo buscador:** el botón de la barra lateral (`Command`, el símbolo ⌘, en el ordenador; la lupa en el móvil) abre la ventana de Ctrl+K (`features/palette`), que busca todo lo que hay en Dory y ofrece sus acciones esenciales. Mide 784 × 568 px, fija, con filas de 44 px, texto de 15 px e iconos de 20; en el móvil ocupa la pantalla. Las categorías van en una fila bajo el campo y las teclas, en el pie. Algo nuevo que se pueda buscar o hacer en Dory se añade ahí, en `entries.tsx` o `command-palette.tsx`. La barra no lleva un campo de búsqueda propio. Lo que Dory ya tiene cargado, como los hilos, aparece al escribir; lo que hay que preguntar al servidor llega después, debajo.
- **Pie de la barra lateral:** la cuenta a la izquierda (`UserCircle` y el nombre, con «Cerrar sesión» en su menú; en desarrollo se ve igual, con «Desarrollo local» y esa opción desactivada) y los botones a la derecha, cerca de la vista principal: ajustes, avisos, uso y, si la hay, actualización. Plegada, los botones van en columna en ese mismo orden, con la actualización encima y la cuenta debajo. Es igual en el ordenador.
- **Filtro de proyecto:** ocupa una línea entera bajo los hilos y encima de la cuenta, separada por líneas. Plegada queda solo su icono, en su propia sección, encima de los botones.
- **Actualización:** siempre es solo un icono con un punto, y nunca va en la cabecera. Al aceptarla, su panel se cierra y queda solo el icono: durante la descarga es el mismo y su círculo se va rellenando, sin número dentro; al instalar y reiniciar pasa a ser `ArrowsClockwise` girando. Al pulsarlo, el panel muestra una sola línea con lo que hace («Descargando actualización», «Instalando y reiniciando») y el porcentaje, sin pasos internos ni detalle por nodo. Solo se abre por sí mismo si la actualización falla.
- **Imágenes y vídeos en la conversación:** solo el contenido con las esquinas redondeadas, sin nombre, tamaño ni marco. Al pasar el ratón, el cursor es la mano y aparece un botón flotante para descargar arriba a la derecha.
- **Imagen ampliada:** sin ventana ni barra, la imagen sobre el fondo oscuro. Los botones de descargar y cerrar están fijos en la esquina de la pantalla y no se mueven con el zoom. Se cierra con Escape, pulsando fuera o, con el dedo, deslizando hacia arriba o hacia abajo. Pulsar fuera solo cierra: nunca actúa sobre lo que hay detrás.
- **Menú de un archivo:** el clic derecho, o mantener el dedo, sobre una imagen (cerrada o ampliada), un vídeo, un adjunto o una referencia a un archivo abre sus acciones.
- **PDF adjuntos:** un PDF se adjunta al mensaje como cualquier archivo y nunca abre el panel por sí solo. Al pulsarlo, en la caja, en la cola, en un mensaje enviado o en una referencia del agente, se abre en el visor del panel derecho.
- **Sin logotipo:** la cabecera de la barra lateral lleva solo el nombre, «Dory», también en el ordenador.
- **No hay barra superior.** La primera fila de cada página lleva `menuInset` (`ui.tsx`), que deja hueco al botón flotante y la alinea con él. `PageHeader` ya lo incluye.
- **Cabecera de un hilo:** sigue el estilo del botón del menú: piezas flotantes de 48 px con la clase `popup`, redondas y con iconos de 20. A la izquierda, el menú; a la derecha, el botón del panel lateral (`SquaresFour`, y `X` con el panel abierto, porque ocupa toda la pantalla), y a su lado, juntos en una sola caja, Tarea e Información. El centro queda vacío, salvo en un capitán, y la conversación pasa por detrás de los botones y de la barra de estado hasta el borde de la pantalla. Se atenúa poco a poco desde los botones hacia arriba, sin desaparecer del todo. El título es la primera fila de la tarjeta de Información, con una línea pequeña debajo que dice a qué pertenece: proyecto o «Chat» y, si lo hay, el hilo del que sale. Al tocar esa fila se abre el menú del hilo, con lo que en el ordenador son enlaces de la cabecera. Tarea e Información son siempre pop-ups: nunca se quedan fijas ni se abren solas al entrar, y se cierran al tocar fuera.
- **Capitán:** no tiene barra propia. Su píldora va en la cabecera: en el móvil, en el hueco central, como otra pieza flotante; en el ordenador, junto al título y en lugar de una etiqueta «Capitán». Lleva la brújula y lo más urgente de la tripulación («1 te necesita», en ámbar con aviso; «2 en curso», en azul; o cuántos hilos hay). Sus iconos son los de un texto pequeño (16 y 14 px), no los de 20 de las demás piezas, y bajo 384 px de ancho pierde la brújula. En el ordenador nunca se encoge: ceden el título y el proyecto, y sin sitio queda en el icono y el número. Al pulsarla se abre un pop-up con el estado completo, la tripulación (abre su panel) y el `Switch` «Actividad interna». Ese pop-up, Tarea e Información se muestran de uno en uno.
- **Capitanes en la barra lateral:** van dentro de «Hilos», sin sección propia, antes que los grupos y los hilos sueltos y sin repetirse en ellos: primero los fijados y después los demás, ordenados como los otros hilos. Su tarjeta apoya sobre dos hojas que asoman 4 y 8 px (`.captain-stack`), con 20 px hasta lo siguiente para que no queden pegadas, que representan a su tripulación: tarjeta y hojas con la superficie de la barra y un borde fino, sin sombra, y en un gris suave al abrirla. La tarjeta tiene más aire y tres filas: el título a todo el ancho; el estado (lo que el capitán pide; si no, su mensaje, el resumen de la tripulación o su estado), en gris salvo que pida atención (ámbar) o haya fallado (rojo); y el icono y nombre del proyecto, si lo tiene, con el tiempo de la última actividad a la derecha. No lleva brújula, rama, PRs, proveedor, modelo, entorno ni chincheta. No se arrastran.
- **Detalles de un capitán:** la tarjeta de Información cuenta su tripulación, por prioridad: «Te necesita» (cada fila empieza por la petición concreta o el error, y debajo el hilo), «En curso», «En espera» (plegada), «Pull requests» (las de toda la tripulación, con sus acciones y el hilo del que salen) y «Terminados» (plegada: marcados como terminados o archivados). Al pie va solo el nodo (con el cambio de entorno): no lleva worktree, rama, Cambios, servidores, automatizaciones, conversaciones relacionadas, «Subagentes» ni límites de uso. Una sección vacía no se pinta. Pulsar un hilo lo abre en el panel lateral, que es donde se gestiona la tripulación y sus instrucciones, con el mismo criterio de «Terminados».
- **Panel lateral:** una sola fila, como en pantalla completa: la flecha para volver a la lista, `PanelSwitcher`, el menú `⋯`, ampliar (solo con un artefacto delante) y la `X` del panel. Las herramientas del artefacto van dentro de `⋯` (`useFoldedTools`). Si algo no cabe, se reduce o pasa a un menú; no se añade otra fila. El PDF conserva la suya para páginas y zoom. Un artefacto ocupa todo el ancho, sin márgenes, tanto en el panel como ampliado; al ampliar solo baja hasta cubrir la barra de pestañas, así que su contenido no cambia de tamaño.
- **Bordes de la pantalla:** la página se dibuja también detrás de la barra de estado, la barra de gestos y las esquinas curvas. Arriba se ve el color de fondo de la página. Lo que ocupa toda la pantalla (barra lateral, ventanas, vistas a pantalla completa) lleva la clase `safe-area` (`index.css`): su fondo llega a los bordes y su contenido queda a salvo. Para un hueco suelto, usa `--safe-top` y `--safe-bottom`, nunca `env()` directo.
- **Teclado.** Si el teclado tapa el campo activo, desplaza solo la zona de escritura necesaria. El resto de la vista conserva su tamaño y su posición. En un artefacto, la búsqueda superior se queda en su sitio. Al comentar una zona, solo sube el comentario. Al escribir al hilo, solo sube la caja de mensaje. Usa `data-keyboard="dock"` para una zona de escritura independiente y `data-keyboard="static"` para un campo que ya queda a la vista. Los paneles laterales (`data-keyboard="panel"`) conservan su altura al escribir fuera de ellos. Al abrirlos mientras escribes, el teclado se cierra.
- **Gestos.** Las superficies de selección y dibujo usan `data-no-swipe` para que arrastrar sobre ellas no abra los paneles laterales.
- **La barra inferior** se mantiene, con las secciones principales y «Más».
- Por debajo de 640 px, los controles miden al menos 44 px de alto. La barra lateral es la excepción: conserva sus medidas del ordenador.
- Lo que aparece al pasar el ratón necesita otra forma de llegar, como una pulsación larga o un menú.
- Los selectores grandes se abren con `Sheet`.

## Textos

- Todo en español, con mayúscula solo al principio.
- **Estados:** usa `COLUMN_LABELS`: Entrada, Por hacer, En curso, Te necesita, En revisión, Para fusionar, Terminado y Cancelado.
- **Antigüedad:** `2 min`, `3 h`, `4 d`, con espacio.
- **Vacíos:** una frase que diga qué falta, como «No hay artefactos.».

## Antes de terminar

- [ ] No hay controles rehechos a mano.
- [ ] La guía recoge lo que el usuario ha aceptado o rechazado en este cambio.
- [ ] Se ve bien en claro, en oscuro y a 412 px de ancho.
- [ ] Las filas y los iconos están alineados.
- [ ] Se puede usar con el teclado y cada botón de icono tiene `title` y `aria-label`.
