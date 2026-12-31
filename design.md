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

En Ajustes, las opciones se agrupan en bloques con `SettingGroup` (con `action` opcional junto al título) y cada opción es una fila `SettingRow` con título y ayuda a la izquierda y el control a la derecha. Para restablecer un valor dentro de una fila, usa un botón compacto de 24 px (`size-6`) con el icono `ArrowCounterClockwise` de 14 px (`size-3.5`), oculto con `disabled:invisible` cuando coincide con el valor por defecto. Cuando un ajuste difiere entre nodos, `NodeDiff` / `ValueDiff` muestra un icono de aviso ámbar (`Warning` relleno) con un `HoverCard` titulado «Difiere entre nodos» y una rejilla de dos columnas (nombre del nodo y valor alineado en monoespaciada).

## Color

Cada color claro lleva su pareja oscura. Los colores oscuros son los de `@theme` en `web/src/index.css`.

| Uso | Claro | Oscuro |
|---|---|---|
| Fondo de la página | `slate-50` | `canvas` (`#0f0f11`) |
| Tarjeta, menú, ventana | `white` | `surface` (`#17171a`) |
| Hover, selección neutra | `slate-100` | `raised` (`#1d1d21`) |
| Opción seleccionada en selectores | `blue-50` + texto `blue-900` (`font-medium`) | `accent-subtle` (`#24243d`) + texto `white` (`font-medium`) |
| Texto principal | `slate-900` | `text` (`#d8d8dc`) |
| Texto secundario | `slate-600` | `text-secondary` (`#aeaeb8`) |
| Texto de apoyo, iconos | `slate-500` | `muted` (`#8e8e98`) |
| Borde de tarjetas y separadores | `slate-200` | `border` (`#1d1d21`) |
| Borde de campos y botones secundarios | `slate-300` | `border-strong` (`#414149`) |
| Acción principal, interruptor activo | `accent` (`#525fc4`) | `accent` (`#525fc4`) |

- No uses `zinc`, `gray`, `neutral` ni colores hexadecimales sueltos.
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
| Esquinas de tarjetas y menús | 8 px, `rounded-lg` |
| Esquinas de ventanas y paneles flotantes | 12 px, `rounded-xl` |
| Círculo completo | Puntos, contadores, pastillas de estado e interruptores |

- Usa `rem`, nunca `px`, en textos y tamaños: la escala de la interfaz depende de ello.
- Fuente de la interfaz: San Francisco en Mac, iPhone y iPad; Inter, incluida en Dory, en el resto. Usa `font-sans`, sin fijar otra familia; el usuario puede elegir la suya en Ajustes.
- Pesos: normal, `medium` para controles y `semibold` para títulos. `bold` solo en el título de página.
- Sin títulos de sección en mayúsculas.
- **Sombras:** solo en lo que flota. `shadow-lg` en menús y `shadow-xl` en ventanas.

## Botones

| Variante | Cuándo |
|---|---|
| `default` | La acción principal, en lavanda en los dos temas |
| `ghost` | Las demás acciones, con borde visible |
| `bare` | Cancelar y acciones discretas dentro de una fila |
| `danger` | Abre una acción peligrosa |
| `destructive` | La confirma dentro del diálogo |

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
- Nada debe saltar al cargar: reserva la altura.
- **Ventanas (`Modal`) y pop-ups:** mantén un tamaño fijo entre pasos o vistas para que los botones no se muevan bajo el ratón. Si un pop-up necesita cambiar de tamaño, hazlo de forma animada (150–200 ms).
- Los campos marcan el foco oscureciendo el borde. Los demás controles muestran el contorno lavanda con el teclado.

## Móvil

- Por debajo de 640 px, los controles miden al menos 44 px de alto.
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
