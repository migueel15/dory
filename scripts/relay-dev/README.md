# Simulador del relay personal

Un «Cloudflare» local para desarrollar el relay (ADR-069): OAuth con PKCE, la parte de la API que usa `internal/cloudflare` y el Worker subido, ejecutado con Miniflare. Es una simulación: nunca se conecta a Cloudflare. Requiere Node 22.19 o posterior.

```sh
npm ci --prefix scripts/relay-dev
node scripts/relay-dev/server.mjs --port 8978
```

Solo escucha en `127.0.0.1`. El estado (scripts, subdominios y Durable Objects) se guarda en `--data` (por defecto `.dev-data/relay-sim`). Los tokens viven en memoria.

## En Dory

- `DORY_RELAY_SIM_URL=http://127.0.0.1:8978`. Solo lo lee una instancia aislada (`scripts/dory-dev`), que usa el cliente `dory-dev`.
- El Worker no está en `*.workers.dev`: en modo simulado la URL del relay es `http://127.0.0.1:8978/workers/<script>` (HTTP y WebSocket).
- El retorno del OAuth sigue siendo `http://127.0.0.1:8977/oauth/callback`.

## Provocar errores

Al arrancar: `--accounts 2`, `--fail upload|onboarding|denied` (una vez, repetible) y `--offline`.

En caliente:

```sh
curl -X POST http://127.0.0.1:8978/control/offline -d '{}'                  # el Worker responde 503
curl -X POST http://127.0.0.1:8978/control/offline -d '{"offline":false}'
curl -X POST http://127.0.0.1:8978/control/accounts -d '{"accounts":2}'
curl -X POST http://127.0.0.1:8978/control/fail -d '{"fail":"upload"}'      # null los borra
curl http://127.0.0.1:8978/control
```

## Diferencias con Cloudflare

- Los nombres de script son únicos entre las dos cuentas demo.
- Los permisos (`scope`) se muestran, pero no se comprueban.
