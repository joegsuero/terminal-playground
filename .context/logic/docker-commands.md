---
tipo: logica
modulo: commands-docker
status: stable
tags: [#commands, #docker, #containers]
ultima_sincronizacion: 2026-12-21
---

# Flujo: Docker Commands

## Descripción
CLI de Docker simulado en memoria (ver [[decisions/ADR-002-docker-simulation.md]]). Un daemon nuevo empieza **vacío**, como una instalación recién hecha: sin contenedores ni imágenes, solo las redes `bridge`, `host` y `none`. Las 12 lecciones construyen todo desde ahí y `src/lib/docker.test.ts` las ejecuta en orden: si un paso falla en el simulador, el test falla.

## Piezas

| Archivo | Rol |
|:---|:---|
| `lib/DockerEngine.ts` | Estado: `containers`, `images`, `volumes`, `networks`, `archives` (tars de `docker save`). Se serializa en `localStorage["docker-engine-v2"]`; `v1` se borra al montar (tenía contenedores de demo que chocaban con las lecciones). |
| `lib/DockerSession.ts` | El REPL. En el host entiende `docker …`, `ls`, `cat`, `pwd`, `echo`, `rm` (solo tars), `$(…)` y backticks, `&&` y `;`, y `> file` / `< file` solo para `save`/`load`. Tras `run -it` o `exec -it` queda **adjunto** a un contenedor hasta `exit` o Ctrl+D. |
| `commands/docker/util.ts` | Contrato `(args, engine) => DockerOutput \| string`, `DockerError` (se lanza con `fail()`), `parseOptions` (flags combinados `-it`, `-aq`, `--x=y`, `stopAtPositional`), refs de imagen, búsquedas, `table()`, tiempos relativos, `confirm()` para prune. |
| `commands/docker/catalog.ts` | Qué hace cada imagen conocida: `service` (sigue corriendo: nginx, postgres, node…), `task` (termina: hello-world) o `shell` (ubuntu, alpine…), tamaño, comando, SO y logs. Una imagen hecha con `build` se comporta como app de Node; una hecha con `commit`/`tag` hereda el comportamiento de su `base`. |
| `commands/docker/containerShell.ts` | Shell de solo lectura dentro del contenedor: `ls`, `cd`, `cat`, `echo`, `env`, `ps`, `hostname`, `uname`… Árbol de ficheros por SO + ficheros del catálogo + puntos de montaje. `docker` dentro da *command not found* y una nota. |

`DockerOutput = { out?, err?, note?, attach? }`. `err` se pinta en rojo y hace que la lección vea la ejecución como fallida; `note` se pinta atenuada: es una aclaración del simulador, no salida del programa.

## Comandos

- **Contenedores:** `run`, `create`, `ps` (`-a -q -l -n -f status=/name=/ancestor= --no-trunc`), `start`, `stop`, `restart`, `kill`, `rm` (`-f`), `logs` (`-f -t -n`), `exec` (`-it`), `inspect` (`-f` con `{{.A.B}}`, `{{json .X}}` y `{{range}}`), `stats` (`--no-stream`), `port`, `commit`, `container …`.
- **Imágenes:** `pull`, `images` (`-q`, filtro por repo, `dangling=true`), `rmi` (`-f`), `tag`, `build` (`-t`, `-f`, `--no-cache`), `save`, `load`, `image …`.
- **Volúmenes y redes:** `volume create|ls|inspect|rm|prune`, `network create|ls|inspect|rm|connect|disconnect|prune`.
- **Sistema:** `--help`, `COMMAND --help`, `--version`, `version`, `info`, `system df|info|prune`.

## Comportamientos que enseñan algo (y están en tests)

- `run` descarga la imagen si falta (`Unable to find image … locally`). Las imágenes que no están en el «Docker Hub» simulado (las tuyas, `my-registry/…`) dan *pull access denied*.
- `run -d` de una imagen `shell` termina al momento (Exited (0)), como en Docker real. Sin `-d`, un `service` imprime sus logs y una nota: el Docker real ocuparía la terminal hasta Ctrl+C.
- Nombre repetido → *Conflict*. Puerto de host ocupado → *port is already allocated* y el contenedor queda `Created`.
- `exit` en `run -it` para el contenedor; en `exec -it`, no. `--rm` borra al parar. Alpine/busybox no tienen `bash`.
- `rmi` se niega si un contenedor usa la imagen, o si se borra por ID una imagen con dos nombres; quitar un nombre de varios solo hace *Untagged*. Reconstruir un tag deja la imagen vieja como `<none>` (dangling).
- `prune` sin `-f` responde «y» por ti y lo dice en una nota.

## Lo que no simula

Streaming (`logs -f`, `stats`, `run` en primer plano: se imprime una vez y se avisa), escritura de ficheros dentro de contenedores, pipes y redirecciones generales, Docker Compose, registros/`push`, y la lectura real del Dockerfile (`build` siempre produce la app de ejemplo).
