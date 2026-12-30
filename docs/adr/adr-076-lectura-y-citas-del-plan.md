# ADR-076: Lectura y citas del plan

- Status: accepted
- Date: 2026-12-30
- Extends: ADR-020, ADR-053

## Contexto

La revisión de un plan suele consistir en leer y comentar varios fragmentos. El editor visual original omitía tablas e imágenes al convertir el documento.

## Decisión

El hilo y la ficha de tarea abren en lectura el Markdown guardado, con el visor de archivos Markdown del panel lateral. «Editar» activa el editor visual, con celdas de tabla editables e imágenes. Marcar una casilla en lectura modifica solo el carácter de estado en el Markdown de la revisión visible.

En el hilo, cada cita conserva el texto seleccionado, la revisión y, cuando se conocen, las líneas de origen. El usuario puede reunir varias citas con comentarios en el borrador.

## Consecuencias

Leer y citar no modifican el plan ni su aceptación. Marcar una casilla sí crea una revisión y requiere aceptar de nuevo el plan. Las líneas sitúan la cita en una revisión concreta y pueden desplazarse después. Para aplicar cambios, el agente debe localizar los fragmentos en el Markdown vigente. Puede agrupar varios reemplazos independientes en una llamada a `plan_edit`.
