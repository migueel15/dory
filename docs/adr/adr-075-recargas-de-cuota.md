# ADR-075 Recargas de cuota por cuenta

- Status: accepted
- Date: 2026-12-30

## Context

Una renovación automática, una recarga canjeable, un saldo y un límite de gasto representan datos distintos. Los proveedores ofrecen conjuntos diferentes y algunas cuentas solo informan del total.

## Decision

Siguiendo el ADR-037, el registro descubre las extensiones opcionales `UsageReader` y `ResetRedeemer`. Cada nodo agrupa la lectura de la cuenta y publica solo las secciones conocidas junto a las ventanas existentes. Para canjear exige una revisión vigente, el identificador de la recarga y una clave de idempotencia. La referencia de cuenta permanece en el nodo.

## Consequences

Las vistas comparten acciones por capacidad. Una lectura fallida deshabilita el canje. Los avisos de vencimiento se identifican por proveedor, cuenta, recarga y umbral para compartirlos en la bandeja de la malla. Los avisos nunca ejecutan el canje.
