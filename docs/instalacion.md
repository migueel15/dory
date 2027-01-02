# Instalación

## Descarga desde GitHub Releases

La opción recomendada es descargar Dory ya compilado desde [GitHub Releases](https://github.com/migueel15/dory/releases). La app de escritorio incluye el núcleo. Solo necesitas descargar el binario independiente si quieres ejecutar el núcleo sin la app.

- [Estable](https://github.com/migueel15/dory/releases/latest) abre la última versión estable. Hasta que se publique la primera, GitHub muestra el listado general.
- [Nightly](https://github.com/migueel15/dory/releases?q=nightly) reúne las compilaciones de `main`. Elige la publicación más reciente que tenga el archivo de tu plataforma en **Assets**.
- [Android](https://github.com/migueel15/dory/releases?q=android) tiene publicaciones independientes con el archivo `dory-android.apk`.

| Sistema | App de escritorio | Núcleo independiente |
| --- | --- | --- |
| Linux | `Dory.AppImage` | `dory-linux-amd64` o `dory-linux-arm64` |
| macOS | DMG `arm64` para Apple Silicon o `x64` para Intel | `dory-darwin-arm64` o `dory-darwin-amd64` |
| Windows | Instalador `Dory-Setup-…exe` | `dory-windows-amd64.exe` |

En Linux, da permiso de ejecución al AppImage con `chmod +x Dory.AppImage` y ábrelo con `./Dory.AppImage`. En macOS, sigue las [instrucciones del DMG](#instalación-y-actualización-en-macos). En Windows, ejecuta el instalador.

## Binario

Para usar solo el núcleo, renombra el archivo descargado a `dory` o `dory.exe`, colócalo en una carpeta del `PATH` y, en Linux o macOS, dale permiso de ejecución con `chmod +x dory` desde esa carpeta. Ejecuta `dory start` para iniciar el nodo.

Al abrir `http://127.0.0.1:7700` por primera vez desde la misma máquina, creas la cuenta del nodo. Escribe una contraseña de al menos ocho caracteres y repítela para confirmarla.

Comandos del núcleo:

| Comando | Qué hace |
|---|---|
| `dory status` | Dice si el núcleo está en marcha, con su nombre y versión |
| `dory start`, `stop`, `restart` | Controla el núcleo: con el servicio si está instalado; si no, `start` lo lanza en segundo plano |
| `dory open` | Arranca el núcleo si hace falta y abre la interfaz en una ventana de app |
| `dory service install`, `uninstall` | Servicio de usuario: systemd (Linux), LaunchAgent (macOS) o entrada de inicio de sesión sin consola (Windows) |
| `dory update` | Instala la última versión del canal del binario (estable o nightly) desde GitHub, también la app de escritorio si la hay, y reinicia el núcleo. Para toda la malla, Entornos → «Actualizar la malla» |
| `dory user create --username X` | Crea una cuenta (contraseña de al menos ocho caracteres en `DORY_PASSWORD`) |
| `dory token create --username X --name N --scopes read,write` | Crea un token para la API o el MCP |

### Compilación local

Como alternativa, instala Go y Node.js con npm y ejecuta desde la raíz del repositorio en Bash.

```sh
scripts/install.sh
```

El script compila la interfaz web y el núcleo, instala `~/.local/bin/dory` y configura el servicio de usuario. Esta compilación usa el canal `dev`. Para actualizarla, vuelve a ejecutar el script con el código actualizado.

### La orden `dory` en macOS

En macOS, la app deja la CLI en `~/.local/bin/dory` y respeta las instalaciones independientes. El `PATH` de las terminales externas se mantiene intacto. Para consultar el estado del nodo, ejecuta la CLI por su ruta completa.

```sh
"$HOME/.local/bin/dory" status
```

Para usar `dory` por su nombre, añade la carpeta al `PATH` de la terminal actual con `export PATH="$PATH:$HOME/.local/bin"`, o escribe esa misma línea manualmente en tu perfil de zsh si lo prefieres. No hace falta `sudo` ni crear enlaces globales.

Al abrirse desde Finder, la app añade al final de su propio `PATH` las carpetas `~/.local/bin`, `/opt/homebrew/bin`, `/opt/homebrew/sbin`, `/usr/local/bin` y `/usr/local/sbin`. Al arrancar, el núcleo de macOS también consulta la shell de inicio de sesión, incluso si se ejecuta como servicio. Añade las carpetas que existen y faltan en su `PATH`, manteniendo la prioridad de las que ya tenía.

Si instalas un agente con Dory abierto, selecciona el Mac en **Ajustes → Proveedores**, elige el agente y pulsa **Comprobar estado**. El núcleo vuelve a consultar la shell antes de buscar los agentes. También lo hace al terminar una instalación o actualización desde esa pantalla. Si falta `gh`, **Nuevo proyecto → Clonar de GitHub** repite la búsqueda tras consultar la shell. No hace falta crear un hilo ni reiniciar la app.

En la terminal integrada, Option permite escribir símbolos según la distribución del teclado. Para enviar Meta+B o Meta+F, pulsa Esc y después `b` o `f`.

### Navegador de los hilos

El navegador de los hilos usa Chromium sin interfaz en el nodo. Si defines `DORY_CHROMIUM`, Dory usa esa ruta. En caso contrario, busca `chromium`, `chromium-browser`, `google-chrome-stable`, `google-chrome` o `chrome` en el `PATH`. Después comprueba las carpetas habituales de Windows o, en macOS, `/Applications` y `~/Applications`. En Mac reconoce Chrome, Chromium, Edge y Brave. Si no encuentra ninguno, intenta descargar Chrome Headless Shell. También puedes instalar Chromium con `sudo pacman -S chromium` en Arch o `sudo apt install chromium` en Debian y Ubuntu.

El perfil (cookies y sesiones) se guarda en `browser-profile/` dentro del directorio de datos y lo comparten todos los hilos del nodo. Chromium arranca al usarlo y se cierra tras 10 minutos sin uso.

Para comprobar las capturas desde la raíz del repositorio, ejecuta `go test -v -count=1 ./internal/browser -run '^(TestHeadlessTab|TestHeadlessInternalScreenshotRealPNG)$'`. Comprueba que ambas pruebas indiquen `PASS`. Si no encuentran un navegador instalado, se omiten (`SKIP`). Cada prueba usa un perfil temporal propio. La prueba interna comprueba los PNG de 1920×1080 y 2560×1440, el aislamiento de las pestañas visibles y el cierre. Si Chromium sigue escribiendo al salir, solo se reintenta el borrado del perfil durante un máximo de cinco segundos. Un error persistente hace fallar la prueba.

## App de escritorio

La app de Electron incluye su propio núcleo y lo ejecuta como proceso hijo. Al cerrar la ventana, Dory sigue en segundo plano. Para detener la app y el núcleo que gestiona, elige **Salir** en el menú del icono de Dory. En Linux hace falta un panel con StatusNotifierItem, como KDE, Waybar o Quickshell, o la extensión AppIndicator de GNOME.

En Linux y macOS, la app deja una copia de la CLI en `~/.local/bin/dory` si esa ruta no contiene una instalación independiente. En Windows añade a la ruta de búsqueda la carpeta del ejecutable incluido.

Para generar el AppImage localmente en Linux, desde la raíz del repositorio, prepara primero la interfaz web y el núcleo.

```sh
(cd web && npm ci --include=dev && npm run build)
mkdir -p desktop/bin
go build -o desktop/bin/dory ./cmd/dory
cd desktop && npm ci && npm run dist
```

En Windows, el instalador pide permiso de administrador una vez para abrir en el firewall el puerto de la malla (7710, TCP), por el que entran el móvil y los demás nodos. Las actualizaciones no lo vuelven a pedir.

El AppImage se publica siempre como `Dory.AppImage`, sin versión. Guárdalo con ese nombre (por ejemplo en `~/Apps/Dory.AppImage`): las actualizaciones reemplazan ese mismo fichero, así que el lanzador, el arranque con la sesión y `dory open` siguen apuntando a la misma ruta. Con una versión en el nombre, el actualizador lo renombraría en cada versión.

### Instalación y actualización en macOS

En las [versiones de Dory](https://github.com/migueel15/dory/releases) elige el DMG que corresponde al procesador de tu Mac.

| Procesador | Archivo |
|---|---|
| Apple Silicon | `Dory-<versión>-arm64-mac.dmg` |
| Intel | `Dory-<versión>-x64-mac.dmg` |

Para actualizar, espera a que terminen los turnos y elige **Salir** en el menú de Dory de la barra de menús. Abre el DMG, copia Dory a `/Applications`, sustituye la versión anterior si la hay y abre la aplicación desde esa carpeta.

Los paquetes de macOS se distribuyen sin firma Developer ID ni notarización de Apple. Si macOS bloquea la apertura, comprueba el origen de la descarga y consulta la [guía de seguridad de Apple](https://support.apple.com/es-es/guide/mac-help/mh40616/mac).

Para generar ambas variantes localmente, usa un árbol limpio en macOS. El archivo compartido `desktop/bin/dory` de una compilación anterior podría sobrescribir el núcleo específico de cada arquitectura. Ejecuta los comandos desde la raíz del repositorio.

```sh
(cd web && npm ci --include=dev && npm run build)
mkdir -p out
CGO_ENABLED=0 GOOS=darwin GOARCH=amd64 go build -o out/dory-darwin-amd64 ./cmd/dory
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -o out/dory-darwin-arm64 ./cmd/dory
mkdir -p desktop/bin/x64 desktop/bin/arm64
install -m 755 out/dory-darwin-amd64 desktop/bin/x64/dory
install -m 755 out/dory-darwin-arm64 desktop/bin/arm64/dory
cd desktop && npm ci && npx electron-builder --mac --x64 --arm64 --publish never
```

## App de Android

Descarga e instala [`dory-android.apk` desde GitHub Releases](https://github.com/migueel15/dory/releases?q=android). La app está en `mobile/`. Encuentra los nodos de tu red local, y por Tailscale los de la malla de un nodo ya emparejado, y abre directamente el que elijas. No necesita un servidor central (ADR-014).

Para compilar una APK de desarrollo en local, ejecuta desde la raíz del repositorio.

```sh
cd mobile && npm ci && npx cap sync android
cd android && JAVA_HOME=/usr/lib/jvm/java-21-openjdk ./gradlew assembleDebug
adb install app/build/outputs/apk/debug/app-debug.apk
```

Gradle necesita JDK 17 o 21, y el SDK de Android en `ANDROID_HOME` o en `mobile/android/local.properties`.

Los cambios en `mobile/` ejecutan la compilación Android independiente. En `main` publica una prerelease `android-<ejecución>-<intento>` con `dory-android.apk`; las PR dejan la APK como artefacto. Un cambio exclusivo en `web/` no ejecuta esta compilación: la interfaz del nodo se carga desde el servidor.

Para instalar sobre una app existente, Android exige el mismo identificador y certificado de firma. CI firma con el keystore de los secretos `ANDROID_KEYSTORE_BASE64` (almacén PKCS12 codificado en base64), `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS` y `ANDROID_KEY_PASSWORD`. En `main`, la compilación falla si faltan; las PR usan una clave debug para el artefacto. La huella SHA-256 del certificado es `C4:8F:4C:7B:4E:DC:08:F5:9F:C9:EE:DE:2E:B3:48:BB:FA:ED:92:E8:2A:CA:1B:A5:98:DE:CB:D2:80:34:4B:76`. Guarda una copia del keystore y su contraseña fuera de GitHub: si se pierden, ninguna APK nueva podrá actualizar las instalaciones existentes. Una app instalada con otra firma, incluidas las APK anteriores a este keystore, debe desinstalarse antes de instalar la nueva, y se pierden sus datos y emparejamientos.

### Actualizar la app

Al abrir la app, Dory consulta las releases de GitHub. Si hay una `android-N` más nueva que la instalada, aparece un aviso en el inicio y el botón **Actualizar** en **Ajustes → Versión**. La app descarga `dory-android.apk`, comprueba que su SHA-256 coincide con el que publica GitHub y abre el instalador de Android, que pide confirmación. La primera vez, Android pide permitir que Dory instale aplicaciones; después hay que volver a pulsar **Instalar**. La variante `devserver` y las compilaciones locales no ofrecen actualizar (ADR-048).

El WebView solicita el permiso de micrófono o cámara de Android cuando una página del nodo emparejado lo necesita; la denegación se respeta. La cámara queda preparada para una futura función de fotos. Android permite modificar estos permisos en los ajustes de la aplicación.

### Probar cambios sin publicar

Para probar cualquier funcionalidad de Dory en desarrollo (móvil y escritorio) desde cualquier nodo, con cambios en vivo y sin esperar a CI ni a una release ([ADR-073](adr-073-flujo-de-desarrollo-con-dory-dev.md)):

- **Preparar el nodo (hub y firma común):**
  - Desde el checkout principal de Dory (no desde un worktree), instala el hub local como servicio de usuario (`127.0.0.1:7730`):
    ```sh
    scripts/dory-dev hub install
    ```
  - Para desinstalarlo, usa `scripts/dory-dev hub uninstall`.
  - Activa el túnel del navegador en los ajustes del nodo para poder conectarte con Dory Dev desde fuera de ese equipo y empareja el dispositivo con el código que muestra el nodo.
  - La firma común de Android (`~/.dory/dev-cache/dev.keystore`) se crea automáticamente la primera vez que se compila y se comparte entre Dory Dev y Dory Prueba. Para reutilizar la misma clave en otro equipo, expórtala e impórtala con `scripts/dory-dev keystore export <ruta>` y `scripts/dory-dev keystore import <ruta>` (`--force` sustituye la que haya).
- **Dory Dev en móvil (Android):** `scripts/dev-android.sh [SERIAL]` compila la variante `devserver` («Dory Dev», `net.dorlab.dory.dev`) con el keystore común y la instala y abre por ADB. Convive con la app estable. El primer cambio al keystore común obliga a desinstalar una vez la Dory Dev anterior (`adb uninstall net.dorlab.dory.dev`). Conecta antes el móvil con **Conectar por Wi-Fi** en el panel Dispositivo (ver [Dispositivos](dispositivos.md)) o con `adb pair` y `adb connect`.
- **Dory Prueba (la app entera de una rama):** desde Dory Dev se compila en el nodo del hilo, se descarga e instala, y se abre ya emparejada con el entorno. Desde la lista también se actualiza la propia Dory Dev.
- **Dory Dev en escritorio (Electron):** `scripts/dev-desktop.sh` abre la lista de entornos (`desktop/dev/`). La lista incluye los hilos de la tripulación de un capitán y sus subagentes; los subagentes de un hilo normal no aparecen. Usa `scripts/dev-desktop.sh install` para crear la entrada «Dory Dev» en el menú de aplicaciones, o `scripts/dev-desktop.sh local` para arrancar el entorno del worktree actual y abrir Electron apuntando a él.
- **Instancia de un worktree:** `scripts/dev.sh` (atajo de `scripts/dory-dev run`) arranca la instancia del worktree actual con datos en `~/.dory/dev-threads/<id>`, puertos propios y Vite en vivo. `scripts/dory-dev status --wait` devuelve la URL; `scripts/dory-dev restart` recompila y reinicia el núcleo; `scripts/dory-dev stop` la detiene.
- **Qué se actualiza en vivo:** el núcleo reenvía la interfaz web directamente a Vite (ya no existe `web-build`), así que los cambios en `web/` se recargan solos; además, los cambios en Go se recompilan y reinician solos. Los cambios en `mobile/www` se ven en la pantalla externa de Dory Prueba sin reinstalar, mientras se haya abierto desde Dory Dev; el resto del código nativo requiere instalar de nuevo.
- **App Android en emulador (Dory Prueba):** `scripts/dory-dev run --android --seed demo` arranca la instancia con la malla encendida y `scripts/dory-dev android` compila **Dory Prueba** (`net.dorlab.dory.prueba`), reserva y arranca uno de sus dos emuladores, instala la app y la abre ya emparejada con la instancia. Requiere KVM, `emulator`, la imagen `system-images;android-36;google_apis;x86_64`, JDK 21 y unos 5 GB libres. `scripts/dory-dev android --build-only` solo deja la APK en la caché, y `scripts/dory-dev logs android` y `logs emulator` leen sus registros.
- **Nodo móvil:** `scripts/dev-mobile.sh` arranca un nodo de desarrollo (`<host>-dev`) con su carpeta de datos propia, el puerto de malla 7720 y la web servida desde `tmp/web-dev`. Un `vite build --watch` la recompila en cuanto cambia `web/`, y el nodo sirve la nueva compilación sin reiniciarse. La página abierta en la app se recarga sola cuando termina cada compilación. Emparéjalo una vez con el código de `scripts/dev-mobile.sh pair`; si no aparece en la lista, escribe su dirección y el puerto 7720 con «+». Cambia los puertos con `DORY_DEV_LISTEN` y `DORY_DEV_MESH_PORT`.

### Dictar ideas con el asistente de Android

Abre Dory una vez tras actualizar para que el dictado pueda usar los entornos ya emparejados. Si hay varios, elige el destino en **Ajustes → Captura de ideas → Guardar ideas en**. Con un único entorno, Dory lo selecciona automáticamente.

En **Ajustes → Captura de ideas → Modelo del asistente** puedes elegir el reconocedor de Android, descargar Moonshine Tiny o Small para español o activar Cohere Nano. El [modelo de transcripción local de los hilos](dictado.md#dictado-en-el-móvil) se elige por separado en **Dictado en Dory**. Si usas Cohere Nano en ambos, solo se descarga una vez. Los modelos se guardan en el móvil y los pesos se descargan después de instalar la APK. Moonshine requiere Android 8 o posterior y transcribe localmente. El reconocedor de Android puede procesar el audio fuera del móvil.

En **Ajustes → Captura de ideas**, pulsa «Configurar» junto a «Asistente digital» para abrir el selector o los ajustes de aplicaciones predeterminadas de Android y seleccionar Dory. En un móvil configurado para abrirlo con el botón de encendido, prueba el gesto. La captura solicita permiso del micrófono la primera vez. El botón central envía la idea y la X la descarta. Una pausa al hablar no envía el texto; al salir, el borrador se conserva y la escucha se pausa. El nodo de Dory recibe el texto definitivo.

La lista de entornos disponibles muestra anuncios recientes de la red local y nodos que una malla emparejada considera conectados o ha descubierto recientemente. Desliza hacia abajo en el inicio para consultar de nuevo los nodos emparejados; los anuncios locales y el descubrimiento de Tailscale se reciben periódicamente. Estos últimos pueden no ser accesibles directamente desde el móvil.

Para emparejar, abre en el ordenador **Entornos → Mostrar código**. En la app selecciona el entorno disponible e introduce el código; para escribir la dirección manualmente, usa el botón «+» junto a «Disponibles para emparejar». Cada nodo se empareja por separado. Los móviles emparejados aparecen en Entornos y se pueden revocar desde ahí.

La interfaz también funciona como PWA si publicas un nodo por HTTPS (`tailscale serve --bg --https=443 http://127.0.0.1:7700`, con `public_origin` y `cookie_secure = true`).

## Versiones

- **Estable**. Cada etiqueta de versión `v*` genera una publicación con esa etiqueta.
- **Nightly**. Cada push a `main` genera una publicación preliminar `nightly-<ejecución>`.
- **Pull requests**. Los binarios y las apps se guardan como artefactos de la ejecución de GitHub Actions. Los cambios en Android generan también una APK de prueba.

El núcleo y la app de escritorio comparten una publicación por ejecución. Cada plataforma añade sus archivos cuando termina de compilar. Si falta tu plataforma en la última publicación, busca la anterior que la incluya.

Para actualizar el núcleo, usa `dory update` en el equipo correspondiente o **Entornos → Actualizar la malla** para varios equipos.
