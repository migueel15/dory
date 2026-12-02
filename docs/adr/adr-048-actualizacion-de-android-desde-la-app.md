# ADR-048: Actualización de Android desde la propia app

- Status: accepted
- Date: 2026-12-02

## Contexto

La app de Android se distribuye como prereleases `android-N` de GitHub (ADR-021), fuera de Google Play. Para actualizarla había que descargar la APK a mano. Además, sin una clave fija en CI, una APK nueva no se podía instalar encima de la anterior.

## Decisión

- CI firma todas las APK publicadas desde `main` con un keystore propio guardado en secretos del repositorio. Si faltan los secretos, la publicación falla en lugar de usar una clave aleatoria.
- La app consulta la API pública de GitHub al abrirse, sin credenciales, y elige la `android-N` más reciente que publique `dory-android.apk` con su `digest` SHA-256.
- La descarga la hace el código nativo. Solo acepta etiquetas `android-N-M` del repositorio, compara el SHA-256 con el publicado y comprueba que la APK es `net.dorlab.dory` con el `versionCode` esperado. Después la entrega al instalador del sistema mediante `FileProvider`, con el permiso `REQUEST_INSTALL_PACKAGES`.
- No hay comprobación en segundo plano ni distribución a través de la malla. La variante `devserver` y las compilaciones locales (`versionCode` 1) no se actualizan solas.

## Consecuencias

- Android pide siempre confirmación y, la primera vez, permiso para instalar aplicaciones de Dory.
- Perder el keystore impide actualizar las instalaciones existentes, que tendrían que reinstalarse perdiendo sus datos.
- Las instalaciones firmadas con otra clave deben desinstalarse una vez.
- Cada apertura de la app hace entre una y tres llamadas a la API de GitHub, dentro del límite de 60 por hora sin autenticar.
