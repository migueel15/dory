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

En Ajustes, cada opción es una fila con título y ayuda a la izquierda y el control a la derecha (`SettingRow`).

## Color

Cada color claro lleva su pareja oscura. Los colores oscuros son los de `@theme` en `web/src/index.css`.

| Uso | Claro | Oscuro |
|---|---|---|
| Fondo de la página | `slate-50` | `canvas` |
| Tarjeta, menú, ventana | `white` | `surface` |
| Hover, selección neutra | `slate-100` | `raised` |
| Texto principal | `slate-900` | `text` |
| Texto secundario | `slate-600` | `text-secondary` |
| Texto de apoyo, iconos | `slate-500` | `muted` |
| Borde de tarjetas y separadores | `slate-200` | `border` |
| Borde de campos y botones secundarios | `slate-300` | `border-strong` |
| Acción principal, interruptor activo | `accent` | `accent` |

- No uses `zinc`, `gray`, `neutral` ni colores hexadecimales.
- **Estados:** azul en curso, ámbar requiere atención, verde correcto, rojo error, gris sin actividad.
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

## Confirmaciones

- Confirma solo lo que borra, detiene trabajo o no se puede deshacer fácilmente.
- Escribe una pregunta corta y, después, la consecuencia: `askConfirm("¿Archivar el hilo? Se borra su worktree.", "Archivar")`. La pregunta queda como título.
- El botón repite el verbo de la pregunta, nunca «Aceptar».
- Si la acción no es peligrosa, pasa `false` como tercer argumento.

## Iconos

- Usa `Icon` sin indicar `weight`: ya elige el trazo de cada icono.
- Grises, salvo que indiquen un estado. Sin recuadro ni fondo.
- El mismo concepto lleva siempre el mismo icono.

## Interacción y movimiento

- El fondo al pasar el ratón cambia al instante, sin transición.
- Las acciones secundarias de una fila aparecen al pasar el ratón sin mover el contenido: reserva su hueco.
- Anima solo lo que se despliega, se mueve o aparece, entre 150 y 200 ms, y respeta `prefers-reduced-motion`.
- Nada debe saltar al cargar: reserva la altura.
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
