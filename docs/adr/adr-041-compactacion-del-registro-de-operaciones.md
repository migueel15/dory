# ADR-041: Compactación del registro de operaciones con instantáneas

- Status: accepted
- Date: 2026-11-24
- Extends: ADR-007

## Context

El registro de operaciones crecía sin límite. Un nodo nuevo tenía que recibir todo el historial para reconstruir las entidades.

## Decision

- Cada nodo anota el vector que obtuvo en su último intercambio con cada par emparejado (`peer_vectors`).
- `Compact` convierte en instantáneas por fila (`row_snapshots`: columnas más recientes e historial de fusión) los prefijos estables en transacciones acotadas. Un prefijo es estable si todos los pares activos lo han recibido. Un par no revocado ni desactivado cuenta como activo si `COALESCE(synced_at, last_seen, paired_at)` está dentro de los últimos 30 días: un par sin acuse recién emparejado o visto recientemente frena la compactación con vector vacío, pero deja de frenarla tras 30 días ausente. Un nodo sin pares activos puede compactar.
- La compactación se detiene antes de la primera operación de una entidad desconocida por el esquema local, para no hacer que un receptor pierda esa operación.
- Un par que pide un prefijo ya compactado recibe `ErrSnapshotRequired` y arranca desde las instantáneas.

## Consequences

- El registro queda acotado por el vector de los pares activos. Un par ausente más de 30 días vuelve a sincronizar desde instantáneas.
- Cierra lo que ADR-007 dejaba pendiente sobre la compactación.
