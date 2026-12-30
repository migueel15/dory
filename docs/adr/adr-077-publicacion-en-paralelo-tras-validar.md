# ADR-077: Publicación en paralelo tras validar

- Status: accepted
- Date: 2026-12-30
- Supersedes (parcialmente): ADR-026

## Contexto

Desde el cambio #661, el workflow de release no publica cada plataforma al terminar su compilación, sino que espera a que `ci-ok` y todas las plataformas estén en verde antes de ejecutar el job `publish`. Sin embargo, ese job seguía subiendo los artefactos de `linux`, `darwin` y `windows` de forma secuencial (alrededor de 1,3 GB en total), y el fallo en una plataforma detenía la publicación de las siguientes. Además, al publicar una segunda versión estable, `scripts/publish-platform.sh` requiere `desktop/node_modules/semver`, que el job `publish` no instalaba.

## Decisión

Se mantiene la regla de publicar únicamente tras validar `ci-ok` y todas las plataformas en verde, conservando el grupo de concurrencia no cancelable de `publish`.

La subida de activos y el avance del manifiesto de cada plataforma se ejecutan en paralelo mediante `scripts/publish-release.sh`:

- `scripts/publish-platform.sh` lee los archivos desde `ASSETS_DIR` (por defecto `out`) y guarda el manifiesto previo en un archivo temporal propio creado con `mktemp` en lugar de una ruta fija en `$RUNNER_TEMP`.
- `scripts/publish-release.sh` lanza a la vez `publish-platform.sh` para `linux`, `darwin` y `windows`, espera a las tres aunque alguna falle, vuelca el registro de cada una en un grupo `::group::`, emite un `::error::` por cada fallo y termina con error si alguna falló.
- El manifiesto de cada plataforma sigue avanzando solo cuando todos sus archivos se han subido correctamente.
- En el job `publish`, cuando `github.ref_type == 'tag'`, se ejecuta `npm ci --ignore-scripts` en `desktop` antes de publicar para disponer de `semver` al comparar versiones estables.

La creación de la release y la combinación de los metadatos de macOS continúan ejecutándose en serie antes de la subida paralela.

## Consecuencias

El tiempo de publicación se reduce al del sistema más lento en lugar de la suma de los tres. Si falla la subida de una plataforma, las otras dos avanzan igualmente su manifiesto y el job termina en rojo informando del fallo concreto. Las versiones estables posteriores pueden comparar correctamente la versión previa publicada con `semver`.
