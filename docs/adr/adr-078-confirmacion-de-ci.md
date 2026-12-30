# ADR-078: Confirmación de la CI por commit e intento

- Status: proposed
- Date: 2026-12-30
- Supersedes (parcialmente): [ADR-070](adr-070-automatizaciones-por-eventos.md), espera de estabilización de la CI

## Contexto

El paso de un minuto no acredita que un workflow haya terminado. En una ejecución con dependencias puede acabar un job antes de que aparezca el siguiente. GitHub también puede [entregar eventos tarde o fuera de orden](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/troubleshooting-webhooks).

## Decisión

Evaluar la CI al recibir el webhook, al suscribirse y durante la reconciliación, sin una espera fija. Confirmar con la API el commit vigente y las [ejecuciones de Actions](https://docs.github.com/en/rest/actions/workflow-runs) junto con las suites, checks y estados. Revalidar la identidad del resultado, incluidos los intentos, antes de elegir la acción.

El filtro de workflow sobre `ci.finished` exige su participación sin reducir el conjunto de comprobaciones. Se conserva `workflow.finished` para observar una ejecución individual.

## Consecuencias

Una espera de rama sin SHA acompaña al siguiente commit si se sustituye el anterior. Un webhook por sí solo no demuestra el éxito. Si la API todavía muestra fases pendientes, Dory vuelve a consultar. Un [workflow encadenado](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run) que GitHub aún no ha anunciado requiere identificar explícitamente la fase final. La disponibilidad de una versión en Releases se verifica por separado.
