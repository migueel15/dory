# ADR-073: Flujo de desarrollo con Dory Dev, hub y túnel

- Status: accepted
- Date: 2026-12-29

## Contexto

El [ADR-069](adr-069-entornos-de-desarrollo-en-dory-dev.md) permitía abrir entornos de `dory-dev` en el móvil con una clave local incrustada en la APK (`app.key`) y anuncios `dory-dev` en la red local. Ese esquema tenía tres problemas: cada entorno compilaba la web por separado (`web-build`), solo servía para móvil en la misma LAN y obligaba a recompilar y no compartir la APK por la clave incrustada.

## Decisión

El flujo de desarrollo de Dory pasa a centrarse en un hub local y un túnel autenticado del propio nodo, sin clave `app.key` ni anuncios `dory-dev`:

1. **Hub local (`dory-dev hub`)**: un único servicio de usuario (`dory-dev-hub.service`, en `127.0.0.1:7730`) gestiona el listado de entornos activos, los registros, las capturas y la compilación o descarga de APKs. Se instala con `scripts/dory-dev hub install` desde el checkout principal de Dory.
2. **Túnel del navegador en el nodo**: cada nodo puede exponer el túnel de desarrollo desde sus ajustes. Las dos apps de desarrollo se emparejan con el nodo usando el código de emparejamiento y un token de dispositivo sobre TLS con fijación de certificado (SPKI pin).
3. **Dos apps de desarrollo**:
   - **Dory Dev (Android)**: variante `devserver` (`net.dorlab.dory.dev`), compilada e instalada con `scripts/dev-android.sh`. Se conecta al hub a través del túnel para elegir y abrir cualquier entorno en vivo. **Dory Prueba** (`net.dorlab.dory.prueba`) es la app completa de la rama: se instala desde Dory Dev o la usa el emulador.
   - **Dory Dev (escritorio)**: app Electron en `desktop/dev/` lanzada con `scripts/dev-desktop.sh` (`list`, `install` para la entrada `.desktop`, o `local` para abrir el worktree actual).
4. **Firma común**: tanto Dory Dev como Dory Prueba se firman con un keystore PKCS12 común (`~/.dory/dev-cache/dev.keystore`, alias `dorydev`, permisos `0600`), exportable e importable entre equipos con `scripts/dory-dev keystore export/import`.
5. **Recarga en vivo**: `web-build` desaparece. El núcleo reenvía a Vite en los entornos de desarrollo y vigila los cambios de Go para recompilar y reiniciar automáticamente.
6. **Identidad local**: se mantiene lo vigente del ADR-069: la identidad administrativa local solo aplica a peticiones en bucle local (nunca por TLS) y la cookie de sesión de un entorno aislado incluye su puerto para no chocar entre worktrees.

## Consecuencias

- Cualquier entorno de cualquier nodo con el túnel activo se prueba desde Dory Dev en móvil o escritorio sin estar en la misma red local ni recompilar la APK por equipo.
- El cambio al keystore común obliga a desinstalar una vez la Dory Dev anterior (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`).
- El ADR-069 queda sustituido por este ADR, conservando las reglas sobre la identidad local y la cookie por puerto.
