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

## GitHub simulado

`DORY_GITHUB_SIM_URL=http://127.0.0.1:8978/github` en una instancia aislada: Dory usa un token ficticio y nunca habla con GitHub. El estado vive en memoria. El repositorio debe estar registrado en esa instancia con su remoto `github.com`.

```sh
S=http://127.0.0.1:8978
curl -X POST $S/control/github -d '{"repo":"o/r","pull":{"number":1,"branch":"feat","sha":"aaa"},
  "commit":{"sha":"aaa","checks":[{"name":"test","status":"in_progress"}]}}'
curl -X POST $S/control/github -d '{"repo":"o/r","commit":{"sha":"aaa","checks":[{"name":"test","conclusion":"failure"}]}}'
curl -X POST $S/control/github -d '{"repo":"o/r","commit":{"sha":"aaa","checks":[{"name":"test","attempt":2}]}}'  # relanzada
curl -X POST $S/control/github -d '{"repo":"o/r","denyHooks":true}'   # crear el webhook responde 403
curl -X POST $S/control/github/deliver -d '{"url":"<url del webhook>","secret":"<secreto>","event":"check_suite",
  "payload":{"action":"completed","repository":{"full_name":"o/r"},"check_suite":{"head_sha":"aaa"}}}'
```

`deliver` solo envía a direcciones locales. No hay issues, comentarios ni revisiones en la API simulada: esos sucesos se prueban con `deliver`.

## Diferencias con Cloudflare

- Los nombres de script son únicos entre las dos cuentas demo.
- Los permisos (`scope`) se muestran, pero no se comprueban.
