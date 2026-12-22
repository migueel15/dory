# ADR-064: Transporte stdio en la pasarela MCP

- Status: accepted
- Date: 2026-12-22

## Context

El [ADR-055 de conectores](adr-055-conectores-mcp-pasarela-centralizada.md) limitaba la pasarela a HTTP. Algunos servidores necesitan un proceso local que intercambia mensajes MCP por entrada y salida estándar.

## Decision

Se mantiene la pasarela del ADR-055 y se sustituye su restricción de transporte. El catálogo identifica stdio mediante `stdio://localhost` y el nodo propietario. Solo la bóveda de ese nodo contiene la orden autorizada, sus argumentos y sus variables.

## Consequences

Importar muestra una vista previa. Autorizar permite iniciar el proceso y volver a iniciarlo al reconectar. El proceso tiene los permisos del usuario de Dory. La configuración replicada por sí sola no permite especificar un ejecutable. La sesión MCP gestiona el cierre y los demás nodos usan la ruta existente por la malla.
