# Dictado

El micrófono del compositor requiere HTTPS o localhost. El navegador entrega el audio al nodo Dory abierto, donde el modelo se ejecuta localmente. En desarrollo, si el nodo está en este ordenador, el audio se procesa aquí.

## Modelos del compositor

No hace falta instalar nada. Al descargar un modelo, si el nodo no tiene motor, Dory descarga [NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp/releases) v0.3.0 (variante CPU) para su sistema, verifica su SHA-256 y lo guarda en `dictation-models/runtime/`. Hay motor para Linux y macOS (x86_64 y arm64) y Windows x86_64.

Dory busca el motor en cada uso, en este orden: `DORY_NEMO_SPEECH_BIN` si está fijada, el motor descargado y `nemo-speech` en el PATH. Para usar otra variante, como CUDA o Vulkan, instálala y fija `DORY_NEMO_SPEECH_BIN` a su ruta absoluta.

En **Ajustes → Dictado**, descarga el modelo y marca **Usar modelo**. La preferencia se guarda en los ajustes del nodo y el navegador mantiene una copia para los atajos. El usuario elige el modelo explícitamente: si el elegido no está instalado en el nodo destino, la interfaz lo indica y no usa otro en su lugar. La sección muestra el destino del audio como «En este dispositivo» o «En el nodo <nombre>». Las descargas se guardan en `dictation-models/` dentro del directorio de datos del nodo.

- **Parakeet TDT 0.6B v3:** inserta el texto al detener la grabación.
- **Nemotron Streaming 3.5 0.6B:** en el navegador y el escritorio inserta una vista previa mientras hablas y completa la transcripción al detener la grabación.
- **Cohere Transcribe 2 Nano (450M)** y **Cohere Transcribe 2 (2B):** modelos multilingües Apache 2.0 (14 idiomas incluido español, 0 % alucinaciones en silencio) en modo batch al detener la grabación, con selector de estilo **Limpio (`clean`)** o **Literal (`verbatim`)**.
  - En local con GGUF (`handy-computer/cohere-transcribe-2.0*-gguf`): al descargar el modelo, Dory descarga automáticamente la librería nativa de [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp/releases) v0.6.0 (`libtranscribe.so` / `libtranscribe.dylib` / `transcribe.dll`), verifica su tamaño y SHA-256, la guarda en `dictation-models/runtime/transcribe/` y la carga directamente sin configuración manual. Opcionalmente se puede usar `transcribe-cli` fijando `DORY_TRANSCRIBE_BIN`.
  - Con servidor externo (vLLM, `mlx-audio` u otro endpoint OpenAI-compatible `/v1/audio/transcriptions`): fija `DORY_COHERE_TRANSCRIBE_URL` (p. ej. `http://127.0.0.1:8000`) y ambos modelos aparecen listos sin descargar GGUF.

Los pesos se comprueban por tamaño y SHA-256; si no coinciden, el modelo se puede reparar. El catálogo indica el estado del motor, el de los pesos, el origen (`local` o `remote`) y el progreso real de la descarga. Al arrancar se eliminan los archivos `.part` huérfanos. Los workers sin peticiones se liberan a los 10 minutos y se relanzan al volver a dictar; una transcripción en curso no se interrumpe.

Pulsa el micrófono en el inicio, dentro de un hilo o al redactar una respuesta a una cita. También está disponible en comentarios de revisión y campos de texto libre como ideas, descripciones y planes. Al terminar puedes editar el texto antes de enviarlo o guardarlo.

Un tono breve ascendente indica que el micrófono ya está grabando. Un tono descendente indica que ha dejado de grabar y empieza a finalizar la transcripción.

## Dictado en el móvil

En la lista de entornos de Android, abre **Ajustes → Dictado en Dory**. Cada entorno emparejado recuerda dónde transcribir los hilos y los campos de texto en este teléfono (ADR-072).

En **Modelo de transcripción local** elige **ML Kit** para ver el texto mientras hablas o descarga y activa **Cohere Nano** para transcribir al terminar. ML Kit requiere Android 12 o superior, los servicios de voz de Google y una primera descarga. La elección se aplica a todos los entornos que usen el móvil y a la recuperación si falla un nodo.

- **Móvil** es la opción inicial. El audio se procesa en el teléfono con el modelo local elegido.
- **Nodo** envía la grabación al entorno abierto cuando terminas de dictar, incluso si el hilo pertenece a otro nodo. Con Nemotron también verás el texto al terminar. Para este modelo, actualiza tanto la app como el nodo. Elige el modelo dentro de ese entorno en **Ajustes → Dictado**. El nodo gestiona la CPU o GPU y puede tener configurado un servidor externo para Cohere.

Si el nodo no puede transcribir, el teléfono vuelve a procesar la grabación completa con su modelo. La siguiente grabación vuelve al nodo. Si también falla el móvil, el audio queda disponible para reintentar. Si ya hay texto y solo falla el envío, Dory conserva la transcripción.

En ambos modos graba el servicio de Android, incluso con otra aplicación en pantalla o con el teléfono bloqueado. Cambiar la preferencia solo afecta a nuevos dictados. **Captura de ideas → Guardar ideas en** sigue eligiendo por separado el destino de las ideas del asistente.

## Dictado persistente

Un dictado dura como máximo 30 minutos y su audio se guarda en el dispositivo mientras hablas (ADR-063).

- **Cambiar de sitio:** si abres otro hilo, una píldora flotante muestra el tiempo y la voz, con botones para pausar y terminar. Al pulsarla vuelves al hilo del dictado.
- **Enviar y salir:** el mensaje se transcribe y se envía aunque ya no estés en el hilo, una sola vez. En la app de Android también con la app fuera de la pantalla; en el navegador, mientras Dory siga abierto en alguna página.
- **Salir sin enviar:** el texto pasa al borrador del hilo donde empezaste.
- **Fallos:** si falla la red o el modelo, el cuadro ofrece **Reintentar** y **Descartar**, y **Pasar al borrador** si ya hay texto. Sin conexión se reintenta solo al recuperarla.
- **Cierre o apagado:** al volver a abrir Dory se transcribe lo que se había grabado.
- **Historial:** **Ajustes → Dictado → Dictados recientes** guarda 24 horas los dictados de este dispositivo para copiarlos, reintentarlos o eliminarlos.

Los comentarios y otros campos sin borrador propio terminan el dictado al cerrarse; su texto queda en el historial.

### Notificación en Android

Mientras dictas, una notificación muestra el hilo, el tiempo y los botones **Pausar**, **Terminar** (deja el texto en el borrador) y **Enviar**. También sale en la pantalla de bloqueo según los ajustes de privacidad del móvil. En Android 16 o superior pide mostrarse como chip con el tiempo en la barra de estado; el sistema decide si lo muestra. Requiere permitir las notificaciones de Dory.

Si otra app usa el micrófono, por ejemplo en una llamada, el dictado queda en espera sin perder lo grabado. Con ML Kit la transcripción puede esperar a que Dory vuelva a la pantalla; Cohere Nano transcribe también en segundo plano.

## Atajo de dictado

`Ctrl+D` inicia o detiene el dictado en el editor activo. Puedes cambiarlo en **Ajustes → Atajos**.

- Si seleccionas texto con un hilo abierto y pulsas el atajo, se abre la respuesta a la cita y empieza el dictado. `Enter` termina el dictado y añade la cita con su respuesta al borrador.
- En el cuadro de mensaje, `Ctrl+D` deja el texto listo para editar. Si pulsas `Enter` mientras dictas, Dory espera al texto final y envía el mensaje.

## Motor Whisper para captura

El flujo de captura existente transcribe mediante whisper.cpp según el ADR-006.

## Puesta en marcha del motor en infra-admin

```sh
sudo apt-get install -y cmake
mkdir -p ~/opt && cd ~/opt
git clone --depth 1 https://github.com/ggml-org/whisper.cpp && cd whisper.cpp
cmake -B build -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=ON
cmake --build build -j6 --target whisper-server
sh ./models/download-ggml-model.sh small-q5_1
sudo cp ~/repos/dory/deploy/whisper-server.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now whisper-server
```

Añade a `~/.config/dory/dory.env` y reinicia Dory:

```sh
DORY_WHISPER_URL=http://127.0.0.1:8178
```

Comprobación: `curl 127.0.0.1:8178/inference -F file=@audio.wav -F language=es -F response_format=json`.

## API

- `GET /api/dictation/models` devuelve el catálogo con el estado del motor, el de los pesos, el origen y el progreso.
- `POST /api/dictation/models/{id}/download` descarga el modelo en segundo plano.
- `POST /api/dictation/models/{id}/cancel` detiene una descarga en curso.
- `POST /api/dictation/models/{id}/verify` comprueba tamaño y SHA-256 de los pesos.
- `POST /api/dictation/models/{id}/repair` vuelve a descargar unos pesos que no coinciden.
- `DELETE /api/dictation/models/{id}` elimina los pesos locales; no toca los binarios de `DORY_NEMO_SPEECH_BIN`, `DORY_TRANSCRIBE_BIN` ni el PATH, y se rechaza mientras el modelo transcribe.
- `POST /api/dictation` crea una sesión.
- `POST /api/dictation/{id}/chunks?seq=n` sube un lote WAV (16 kHz mono, máx. 2 MiB), en orden desde 0.
- `GET /api/dictation/{id}` devuelve el texto parcial y los lotes pendientes.
- `POST /api/dictation/{id}/finish` con `{"mode":"insert"}` espera y devuelve el texto; con `{"mode":"send","target":{"kind":"capture","project_id":"…"}}` o `{"kind":"thread","thread_id":"…"}` el backend lo entrega al terminar: crea una tarea en el inbox o envía el texto al hilo.

## Troceado

- El cliente mide la energía (RMS) en marcos de 100 ms; por debajo de 0,01 es silencio.
- Un lote se envía tras ~1 s de silencio si lleva ≥1,5 s de voz; desde 4 s, en el primer marco silencioso; a los 6 s, en el marco más callado, con 0,5 s de solape con el siguiente.
- Antes de subirlo, cada silencio de más de 0,6 s se acorta a 0,3 s. Un lote sin voz no se sube.
- El servidor también ignora un WAV sin voz: avanza `seq` pero no lo transcribe.
- Cada lote se transcribe con `prompt` = últimas 30 palabras del texto de la sesión.
- El parcial se consulta cada segundo.
