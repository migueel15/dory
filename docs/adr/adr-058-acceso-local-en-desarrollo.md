# ADR-058: Acceso local en desarrollo

- Status: parcialmente sustituido por ADR-069
- Date: 2026-12-12

## Contexto

El alta inicial y el inicio de sesión bloquean la automatización de la interfaz en perfiles nuevos.

## Decisión

Los scripts de desarrollo web y de escritorio compilan el nodo con la etiqueta `dorydev`. Solo en modo local, con la malla desactivada y sin origen público, la API admite una identidad administrativa temporal. MCP conserva su autenticación.

## Consecuencias

La aplicación instalada queda fuera de este modo. Cualquier proceso local puede administrar el nodo de desarrollo mientras esté activo. Hay que mantener sus datos separados y evitar exponer sus puertos mediante túneles o proxies.
