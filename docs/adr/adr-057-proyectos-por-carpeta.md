# ADR-057: Carpeta del proyecto y raíz de Git

- Status: accepted
- Date: 2026-12-11
- Amends: ADR-017

## Context

Dos carpetas de un repositorio pueden corresponder a trabajos independientes. Usar el remoto como única identidad hacía que elegir `Universidad/IOT` o `Universidad/IA` abriera el mismo proyecto en `Universidad`. Una carpeta vacía tampoco tenía remoto con el que registrarse.

## Decision

Dory guarda la carpeta elegida por proyecto y nodo en `project_locations` para carpetas sin remoto y subdirectorios. Las raíces con remoto conservan la identidad y las rutas de ADR-017. Git se detecta al abrir un hilo y su raíz se resuelve por separado del directorio de trabajo.

## Consequences

- La creación del proyecto y su primera ubicación se replican en una transacción. Añadir otro entorno consiste en elegir allí la carpeta del mismo proyecto. La malla comparte las rutas, sin copiar el contenido.
- Registrar una carpeta no inicializa Git. Sin commits el hilo trabaja directamente en ella. Si se inicializa Git más adelante, el proyecto conserva su identidad.
- Los proyectos hermanos separan hilos, tareas y memorias. El historial, las ramas y las operaciones sobre el checkout son comunes. La carpeta inicial del proceso no constituye un límite de acceso.
- En un worktree se conserva la ruta relativa a la raíz Git. Si la rama no contiene esa carpeta, se rechaza el inicio y se revierte el worktree recién creado. El runtime contabiliza los hilos por raíz para que la limpieza respete los demás usuarios del mismo árbol.
- El remoto del padre no se registra de nuevo para cada subcarpeta. Las operaciones de GitHub que requieren un repositorio vinculado siguen dependiendo de ese vínculo.
