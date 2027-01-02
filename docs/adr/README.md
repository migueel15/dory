# Decisiones de arquitectura

| ADR | Título | Estado |
|---|---|---|
| [ADR-001](adr-001-estados-estructurados.md) | Estados estructurados para items y features | superseded por ADR-007 |
| [ADR-002](adr-002-conexion-t3-code.md) | Conexión directa con las instancias de T3 Code | superseded por ADR-008 |
| [ADR-003](adr-003-notificaciones-persistentes.md) | Notificaciones persistentes por usuario | superseded por ADR-009 |
| [ADR-004](adr-004-definicion-interactiva.md) | Definición interactiva de tickets con plan versionado | accepted |
| [ADR-005](adr-005-suscripcion-t3-code.md) | Suscripción persistente a T3 Code | superseded por ADR-008 |
| [ADR-006](adr-006-dictado-local.md) | Transcripción local del dictado en el servidor | accepted |
| [ADR-007](adr-007-malla-de-nodos.md) | Malla de nodos iguales con SQLite y registro de operaciones | parcialmente sustituido por ADR-041 |
| [ADR-008](adr-008-runtime-propio.md) | Runtime de agentes propio, sin T3 Code | parcialmente sustituido por ADR-025, ADR-039 y ADR-040 |
| [ADR-009](adr-009-malla-y-avisos.md) | Emparejamiento, sincronización y avisos entre nodos | accepted |
| [ADR-010](adr-010-contexto-entre-proveedores.md) | Contexto entre proveedores de un mismo hilo | accepted |
| [ADR-011](adr-011-modelos-de-dictado-local.md) | Modelos de dictado local para el compositor | parcialmente sustituido por ADR-049 |
| [ADR-012](adr-012-directorios-de-estado-local.md) | Directorios de estado local | accepted |
| [ADR-013](adr-013-herramientas-comunes.md) | Herramientas comunes entre arneses | accepted |
| [ADR-014](adr-014-app-movil.md) | App de Android que se conecta directamente a cada nodo | accepted |
| [ADR-015](adr-015-sesiones-interactivas.md) | Sesiones interactivas de los arneses | parcialmente sustituido por ADR-037 |
| [ADR-016](adr-016-actualizacion-de-la-malla.md) | Actualización de la malla desde las releases de GitHub | parcialmente sustituido por ADR-021 |
| [ADR-017](adr-017-proyectos-por-repositorio-y-entorno.md) | Proyectos únicos por repositorio y entornos replicados | accepted |
| [ADR-018](adr-018-antigravity-acp.md) | Antigravity CLI mediante ACP | parcialmente sustituido por ADR-042 |
| [ADR-019](adr-019-validacion-de-contrasenas-locales.md) | Validación de contraseñas de cuentas locales | accepted |
| [ADR-020](adr-020-plan-como-documento.md) | El plan de una tarea es un documento Markdown editable | accepted |
| [ADR-021](adr-021-publicacion-por-plataforma.md) | Publicación independiente por plataforma | parcialmente sustituido por ADR-026 |
| [ADR-022](adr-022-captura-de-ideas-desde-android.md) | Captura de ideas desde el asistente de Android | superseded by ADR-023 |
| [ADR-023](adr-023-modelos-del-asistente-android.md) | Modelos del asistente de Android | accepted |
| [ADR-024](adr-024-navegador-del-hilo.md) | Navegador del hilo con dos motores | accepted |
| [ADR-025](adr-025-credenciales-mcp-por-hilo.md) | Credenciales MCP por hilo gestionado | accepted |
| [ADR-026](adr-026-release-compartida-por-ejecucion.md) | Release compartida por ejecución | parcialmente sustituido por ADR-077 |
| [ADR-027](adr-027-registro-local-de-consumo.md) | Registro local de consumo por turno | accepted |
| [ADR-028](adr-028-skills-del-sistema.md) | Skills del sistema empaquetadas en el binario | accepted |
| [ADR-029](adr-029-nucleo-dentro-de-la-app.md) | El núcleo vive dentro de la app de escritorio | accepted |
| [ADR-032](adr-032-esquema-replicado.md) | Registro del esquema replicado y tipos web generados | accepted |
| [ADR-033](adr-033-estado-local-en-sqlite.md) | Estado local en SQLite | accepted |
| [ADR-034](adr-034-protocolo-de-malla.md) | Protocolo versionado entre nodos de la malla | accepted |
| [ADR-035](adr-035-repositorios-tipados.md) | Repositorios tipados para las entidades replicadas | accepted |
| [ADR-036](adr-036-estado-de-hilos.md) | Estado de hilos fuera del registro replicado | accepted |
| [ADR-037](adr-037-contrato-de-arneses.md) | Contrato de arneses basado en capacidades | accepted |
| [ADR-038](adr-038-aplicacion-de-hilos.md) | Capa de aplicación para los hilos | accepted |
| [ADR-039](adr-039-actor-por-hilo-y-cola-persistida.md) | Actor por hilo y cola persistida | accepted |
| [ADR-040](adr-040-registro-de-eventos-por-hilo.md) | Registro de eventos por hilo y stream SSE reanudable | accepted |
| [ADR-041](adr-041-compactacion-del-registro-de-operaciones.md) | Compactación del registro de operaciones con instantáneas | accepted |
| [ADR-042](adr-042-adaptador-acp-generico.md) | Adaptador ACP genérico con perfiles | accepted |
| [ADR-043](adr-043-errores-y-mensajes-con-codigo.md) | Errores y mensajes con código | accepted |
| [ADR-044](adr-044-capa-de-aplicacion-y-dominio.md) | Capa de aplicación y dominio | accepted |
| [ADR-045](adr-045-sesiones-del-usuario-en-el-navegador.md) | Sesiones del usuario solo en el navegador visible | accepted |
| [ADR-046](adr-046-adopcion-de-tareas-externas.md) | Adopción de tareas externas | accepted |
| [ADR-047](adr-047-explorador-y-editor-de-archivos-del-hilo.md) | Explorador y editor de archivos del hilo | accepted |
| [ADR-048](adr-048-actualizacion-de-android-desde-la-app.md) | Actualización de Android desde la propia app | accepted |
| [ADR-049](adr-049-dictado-en-el-movil-con-ml-kit.md) | Dictado de los hilos en el móvil con ML Kit | parcialmente sustituido por ADR-063 y ADR-072 |
| [ADR-050](adr-050-artefactos.md) | Artefactos como entidad de Dory | accepted |
| [ADR-050](adr-050-papelera-y-purga-replicada.md) | Papelera y purga replicada con marcas de borrado | accepted |
| [ADR-051](adr-051-pizarra-con-excalidraw.md) | Pizarra como artefacto con Excalidraw | accepted |
| [ADR-052](adr-052-historial-y-limpieza-de-artefactos.md) | Historial reciente y limpieza local de artefactos | accepted |
| [ADR-053](adr-053-visuales-mermaid-vega-lite.md) | Visuales en las respuestas con Mermaid y Vega-Lite | accepted |
| [ADR-054](adr-054-artefactos-ejecutables.md) | Artefactos ejecutables (`app` y `html`) | accepted |
| [ADR-055](adr-055-modo-de-hilo.md) | Modo de hilo: conversación general separada del desarrollo | accepted |
| [ADR-055](adr-055-conectores-mcp-pasarela-centralizada.md) | Conectores MCP y pasarela centralizada | superseded by ADR-064 |
| [ADR-055](adr-055-carga-diferida-de-herramientas-mcp.md) | Carga diferida de herramientas MCP | accepted |
| [ADR-057](adr-057-proyectos-por-carpeta.md) | Carpeta del proyecto y raíz de Git | accepted |
| [ADR-058](adr-058-acceso-local-en-desarrollo.md) | Acceso local en desarrollo | parcialmente sustituido por ADR-069 |
| [ADR-059](adr-059-administracion-de-proveedores.md) | Administración de proveedores por nodo | accepted |
| [ADR-060](adr-060-preguntas-asincronas.md) | Preguntas asíncronas con entrega según la sesión | accepted |
| [ADR-061](adr-061-ciclos-de-hilo.md) | Ciclos de trabajo por hilo | accepted |
| [ADR-062](adr-062-hilos-y-tareas.md) | Hilos y tareas | accepted |
| [ADR-063](adr-063-dictado-persistente.md) | Dictado persistente | parcialmente sustituido por ADR-072 |
| [ADR-064](adr-064-transporte-stdio-mcp.md) | Transporte stdio en la pasarela MCP | accepted |
| [ADR-065](adr-065-vista-de-referencias-externas.md) | Vista de referencias externas | proposed |
| [ADR-066](adr-066-chats-laterales.md) | Chats laterales | proposed |
| [ADR-067](adr-067-instancia-de-desarrollo-por-hilo.md) | Instancia de desarrollo por hilo | parcialmente sustituido por ADR-069 |
| [ADR-069](adr-069-entornos-de-desarrollo-en-dory-dev.md) | Entornos de desarrollo en Dory Dev sin emparejar | superseded by ADR-073 (conserva identidad local y cookie por puerto) |
| [ADR-069](adr-069-relay-personal.md) | Relay personal en la cuenta de Cloudflare del usuario | proposed |
| [ADR-070](adr-070-imagenes-markdown.md) | Imágenes de Markdown y documentos autónomos | proposed |
| [ADR-070](adr-070-automatizaciones-por-eventos.md) | Automatizaciones y suscripciones de hilos por eventos | parcialmente sustituido por ADR-078 |
| [ADR-071](adr-071-avisos-entre-dispositivos.md) | Avisos automáticos entre dispositivos | proposed |
| [ADR-072](adr-072-dictado-por-nodo-en-android.md) | Destino del dictado por emparejamiento en Android | accepted |
| [ADR-073](adr-073-flujo-de-desarrollo-con-dory-dev.md) | Flujo de desarrollo con Dory Dev, hub y túnel | accepted |
| [ADR-074](adr-074-turnos-auxiliares-sin-conversacion.md) | Turnos auxiliares sin conversación guardada | accepted |
| [ADR-075](adr-075-recargas-de-cuota.md) | Recargas de cuota por cuenta | accepted |
| [ADR-076](adr-076-lectura-y-citas-del-plan.md) | Lectura y citas del plan | accepted |
| [ADR-077](adr-077-publicacion-en-paralelo-tras-validar.md) | Publicación en paralelo tras validar | accepted |
| [ADR-078](adr-078-confirmacion-de-ci.md) | Confirmación de la CI por commit e intento | proposed |
| [ADR-079](adr-079-destinos-de-automatizaciones.md) | Destinos persistentes de las automatizaciones | accepted |
| [ADR-080](adr-080-permisos-de-automatizaciones.md) | Permisos de los agentes en Automatizaciones | proposed |
| [ADR-081](adr-081-lectura-de-mensajes-por-mcp.md) | Lectura de mensajes por MCP | accepted |
| [ADR-082](adr-082-capitanes.md) | Capitanes (hilos orquestadores de tripulación) | proposed |
