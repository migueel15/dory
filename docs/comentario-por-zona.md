# Comentario por zona

Permite seleccionar con el ratón una región rectangular de una vista visual del panel lateral (como el navegador del hilo) y enviarla al agente con un comentario.

## Cómo usarlo

1. Pulsa el botón de bocadillo (`ChatCircle`) en la barra de la vista.
2. Arrastra sobre la vista para marcar la zona de interés. Mientras el modo está activo, la vista no recibe clics ni teclas.
3. Escribe tu pregunta en el cuadro que aparece junto a la zona y elige:
   - **Enviar** (`⌘/Ctrl+↵`): sube el recorte y la captura de contexto y envía el mensaje al instante.
   - **Añadir al mensaje**: añade la zona como cita al borrador del cuadro de mensaje, para combinar varias zonas o texto antes de enviar.
4. Pulsa `Esc` para cancelar la selección o salir del modo.

El agente recibe dos imágenes adjuntas (`zona-recorte.jpg` a resolución nativa y `zona-contexto.jpg` con la zona marcada) junto con una cabecera con el origen y las coordenadas normalizadas. En el chat se muestra una tarjeta compacta con la miniatura del recorte.

## Integrar una vista nueva

El componente genérico vive en `web/src/components/zone-comment/` y no depende del origen de la imagen:

- `ZoneCommentButton`: botón de barra con estado activo.
- `ZoneCommentLayer`: capa de selección sobre el contenido y cuadro de comentario (`ZoneCommentBox`).

Cada vista solo debe implementar el contrato `capture`:

```ts
type Capture = (rect: NormalizedRect) => Promise<{
  crop: Blob;
  context: Blob;
  meta: { source: string; label: string; detail?: string };
}>;
```

- `rect` llega en coordenadas normalizadas (`0`–`1`), ya ajustadas al `object-contain` si se pasa `contentSize`.
- `captureImageZone(src, rect)` en `web/src/lib/zone-capture.ts` genera el recorte nativo y la captura de contexto escalada (máx. 1280 px) con el rectángulo dibujado.
- `submitZoneComment(threadId, submission)` en `web/src/features/chat/zone-comment-submit.ts` sube las imágenes y envía o añade la cita al borrador del hilo.
