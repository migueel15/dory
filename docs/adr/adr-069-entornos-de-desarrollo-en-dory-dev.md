# ADR-069: Entornos de desarrollo en Dory Dev sin emparejar

- Status: superseded by ADR-073 (se conserva la identidad local y la cookie por puerto)
- Date: 2026-12-27

## Contexto

Probar un cambio en un móvil real exigía arrancar el entorno con `--android`, pedir un código y escribirlo en la app. El [ADR-067](adr-067-instancia-de-desarrollo-por-hilo.md) dejaba los demás entornos fuera de la red, y el [ADR-058](adr-058-acceso-local-en-desarrollo.md) quitaba el acceso local sin contraseña a cualquier nodo con la malla encendida.

## Decisión

Todos los entornos de `dory-dev run` abren un puerto TLS para el móvil, compilan la web para servirla por él y se anuncian en la red local como `dory-dev`. Los nodos instalados y la app estable solo escuchan `dory`, así que no los ven. El emparejado entre nodos sigue desactivado.

Cada equipo tiene una clave aleatoria en `~/.dory/dev-cache/app.key`, legible solo por su usuario. La APK de «Dory Dev» compilada en ese equipo la lleva dentro. Al ver el anuncio, la app envía una prueba HMAC de la clave ligada al certificado del entorno, este responde con la prueba inversa y le da un token de dispositivo. La clave no viaja, y la prueba que reciba un nodo falso no sirve ante otro. Un nodo sin clave responde 404.

La identidad administrativa local se mantiene en los nodos aislados con el puerto del móvil abierto, pero nunca para una petición que llega por TLS. La cookie de sesión de un nodo aislado incluye su puerto, porque los navegadores comparten las cookies entre los puertos de un mismo equipo.

`--android` queda solo para el emulador, que no recibe los anuncios y sigue usando el enlace con código.

## Consecuencias

Un entorno recién arrancado aparece en el móvil y se abre con un toque. Cada entorno compila además la web y queda expuesto en la red local: quien tenga la clave, o la APK que la contiene, administra los entornos de ese equipo. Por eso esa APK no se publica ni se comparte. Para revocarla se borra `app.key`, se reinician los entornos y se reinstala la app; los tokens ya concedidos duran lo que los datos de cada entorno.
