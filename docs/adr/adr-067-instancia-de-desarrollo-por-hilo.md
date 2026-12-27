# ADR-067: Instancia de desarrollo por hilo

- Status: parcialmente sustituido por ADR-069
- Date: 2026-12-24

## Contexto

El desarrollo usaba una única instancia compartida por todos los checkouts, con datos en `~/.dory/dev` y puertos fijos. Varios hilos no podían probar Dory a la vez sin pisarse, y la instancia compartida no tenía el aislamiento necesario para que un agente la manejara.

## Decisión

Cada worktree tiene su propia instancia de desarrollo, identificada por su ruta y con datos en `~/.dory/dev-threads/<id>`, puertos loopback propios y un supervisor por instancia.

El aislamiento tiene dos capas. El modo aislado solo se compila y se obedece con la etiqueta `dorydev`, que un binario instalado no incluye. Además, la variable `DORY_ISOLATED=1` activa el comportamiento aislado: sin malla salvo con `--android`, GitHub en solo lectura, ajustes propios, sin mantenimiento de worktrees ni sondeos de GitHub, y con carpetas `home` y `repos` dentro de los datos de la instancia. La identidad administrativa local sigue el [ADR-058](adr-058-acceso-local-en-desarrollo.md) y solo se concede en loopback con la malla apagada y sin origen público.

`--android` es la excepción que enciende la malla de la instancia para que la app del emulador alcance el núcleo en `10.0.2.2:<mesh_port>`. Usa como máximo dos emuladores propios de `dory-dev`, para no tocar otros AVD ni móviles del usuario. Solo «Dory Dev» tiene el filtro del enlace `dorydev://pair`, y la app solo lo acepta si la dirección es exactamente `10.0.2.2` con puerto numérico: así una página web no puede emparejar la app con un nodo ajeno. El código de un solo uso se pide justo antes de abrir la app y no se muestra ni queda en los registros.

La copia saneada de los datos de producción tiene una identidad de nodo nueva y se escribe con la API del registro de operaciones, nunca copiando filas directamente de sus tablas. La instancia no lee ni escribe sesiones, tokens, pares, secretos, credenciales ni manifiestos del nodo instalado.

El control vive fuera del producto: las órdenes están en `cmd/dory-dev` y la lógica en `internal/devnode`. Al binario `dory` solo llegan mejoras generales del navegador y del chat que necesita el producto.

El móvil es la misma web vista a 412 px de ancho, sin emular un dispositivo ni mantener una interfaz paralela.

## Consecuencias

Varios hilos pueden trabajar en paralelo sin compartir datos ni puertos, y cada agente puede arrancar, consultar, recorrer y detener su instancia con las mismas herramientas. El proceso de desarrollo queda fuera de las rutas del producto y no altera la instalación del usuario. Detener o borrar la instancia no toca los datos reales.
