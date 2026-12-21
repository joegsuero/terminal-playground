# Terminal Playground — Análisis de producto, plan de mejora, posicionamiento y monetización

> Documento de estrategia de producto. Fecha: 2026-08-30.
> Basado en auditoría del código en `main` (commit `1ee3bb6`), del sitio desplegado, y de la actividad pública del repo.

---

## 0. TL;DR — las cinco cosas que importan

1. **~~🔴 CRÍTICO: el producto que la gente usa no es tu código.~~ ✅ RESUELTO el 2026-09-01 — desplegado. Se conserva el diagnóstico original por su valor histórico.** El sitio en GitHub Pages está construido desde el **11 de agosto de 2025**. `main` está en **5 de julio de 2026**. Hay **~12 meses de trabajo invisible** para los usuarios: la reescritura completa del motor de shell, xterm.js, tmux, editores, y las correcciones de bugs. El único issue abierto (#1, "echo no crea archivos") **ya está arreglado en el código** (`ShellSession.writeRedirect`, `src/lib/ShellSession.ts:387`) pero sigue roto en producción desde febrero. Un usuario ya te lo señaló públicamente el 20 de agosto: *"deployment to gh_pages is behind 😢 could we expect a rollout soon?"*. **Esto es un `yarn deploy`. Es la acción de mayor ROI de todo el documento y cuesta 10 minutos.**
2. **El activo real no es la web, es el motor.** Tienes ~13.400 líneas de TypeScript que implementan un shell POSIX-ish funcional (pipes, redirecciones, globs, expansión de llaves, sustitución de comandos, aliases, VFS, tmux, vim/nano) que corre **100% en el cliente, sin servidor, coste marginal cero**. Killercoda, KodeKloud, Play with Docker y Labex hacen esto con contenedores reales y pagan infraestructura por cada sesión. Tú no. Eso es un posicionamiento defendible y monetizable.
3. **El bucle de aprendizaje no valida nada.** Las lecciones tienen un botón "Try This Command" que **escribe el comando por el usuario** y un botón "Next" que marca la lección como completada sin comprobar nada (`TutorialBase.tsx:44-58`). El usuario puede "completar" todo el curso sin escribir una sola tecla. Sin validación no hay aprendizaje, sin aprendizaje no hay retención, y sin retención no hay producto que monetizar.
4. **Hay producto muerto en el repo.** `useAchievements.ts` (171 líneas, 9 logros) y `useChallenges.ts` (187 líneas, retos diarios con pistas y dificultad) **no están importados en ningún componente**. Están escritos, funcionan, y no se renderizan. `FooterSection` se importa en `Index.tsx` pero nunca se renderiza. Tienes gamificación completa a un `import` de distancia.
5. **Monetizar hoy no es el problema; distribuir sí.** Con 5 estrellas y 0 forks, cualquier plan de precios es teoría. La secuencia correcta es: **desplegar → validar → instrumentar → distribuir → monetizar**, en ese orden. Los modelos de monetización están en la §7 con números realistas, pero ninguno funciona antes de resolver los pasos 1-4.

---

## 1. Qué es hoy el repositorio (estado real, con evidencia)

### 1.1 Métricas del repo

| Métrica | Valor |
|:---|:---|
| Creado | 2025-08-08 |
| Último push a `main` | 2026-07-05 |
| **Último build desplegado (`gh-pages`)** | **2025-08-11** ⚠️ |
| Estrellas / Forks / Watchers | 5 / 0 / 5 |
| Issues abiertos | 1 (#1, con 1 comentario de un tercero) |
| Lenguaje | TypeScript |
| Archivos en `src/` | 161 |
| LOC (`.ts` + `.tsx`) | 13.421 |
| Bundle de producción | 806 kB JS (235 kB gzip), **un solo chunk** |
| Tests | **0** |
| CI/CD | **Ninguno** (no existe `.github/`) |
| LICENSE (archivo) | **No existe** (el README dice MIT) |
| CONTRIBUTING.md | **No existe** (el README lo enlaza, comentado) |

### 1.2 Arquitectura (esto está bien hecho)

```
src/
├── lib/                    ← EL ACTIVO. Motor agnóstico de framework.
│   ├── ShellSession.ts     (513 L)  Sesión: cwd, env, aliases, historial, pipeline
│   ├── ReadlineShell.ts    (458 L)  Edición de línea, historial, autocompletado
│   ├── shell.ts            (384 L)  Tokenizer, parser, expansión de llaves, redirecciones
│   ├── vfs.ts              (274 L)  Filesystem virtual (mapa path → entries)
│   ├── DockerSession.ts    (138 L)  Sesión Docker
│   ├── ansi.ts / repl.ts / DockerEngine.ts / terminalUtils.ts
├── commands/
│   ├── linux/              54 módulos (ls, grep, awk, sed, find, tar, xargs, tee...)
│   └── docker/             11 módulos (run, ps, images, build, exec, logs...)
├── components/Terminal/    xterm.js + tmux + overlay de editores (vim/nano)
├── components/Tutorial/    Acordeón de lecciones
├── data/                   linuxLessons.ts (247 L) + dockerLessons.ts (264 L)
├── hooks/                  useAchievements + useChallenges ← NO USADOS
└── store/terminalStore.ts  Zustand + persist (progreso, stats, streak, logros)
```

**Lo que está genuinamente bien:**

- La separación motor / UI es limpia y está documentada (`.context/` con ADRs, mapas y notas de lógica — un detalle poco común y valioso).
- El contrato `Command.execute(args, fs, history, stdin)` hace trivial añadir comandos. 54 comandos Linux es una cobertura seria.
- El pipeline real soporta `|`, `>`, `>>`, `<`, `2>`, `2>>`, `&>`, `2>&1`, `/dev/null`, sustitución de comandos y expansión de llaves (`src/lib/ShellSession.ts:286-390`). Esto no es un "simulador de juguete".
- El VFS y el estado del daemon Docker **sí persisten** en localStorage (`LinuxTerminal.tsx:17-20`, `DockerTerminal.tsx:15-18`). El `todo.md` está desactualizado en este punto.
- La migración a xterm.js con multiplexado tmux y editores en overlay es un salto de calidad real frente a un `<div>` con líneas.

### 1.3 Problemas encontrados (ordenados por impacto en el usuario)

| # | Problema | Evidencia | Impacto |
|:--|:---|:---|:---|
| P1 | **Producto desplegado 12 meses desfasado** | `gh-pages` = 2025-08-11; `main` = 2026-07-05 | 🔴 Crítico |
| P2 | **Issue #1 arreglado pero no entregado** | `writeRedirect` existe en `ShellSession.ts:387`; issue abierto desde 2026-02-18 | 🔴 Crítico |
| P3 | **Deploy manual** (`npm run deploy` con `gh-pages`), sin CI | No existe `.github/workflows/` | 🔴 Causa raíz de P1 — *mitigado, no eliminado: ver Registro de avance* |
| P4 | ◐ **Las lecciones no validan nada** — 2026-12-21: se valida el comando ejecutado; falta validar el estado (§1.1) | `TutorialBase.tsx:44-58`: `Next` → `completeLesson()` sin comprobación | 🟠 Alto |
| P5 | ~~**"Try This Command" escribe por el usuario**~~ ✅ Resuelto 2026-12-21 | `LessonAccordion.tsx:33`: `setCommandToExecute(...)` | 🟠 Alto |
| P6 | ~~**Gamificación muerta**~~ ✅ Resuelto 2026-09-02 | `grep` de `useAchievements`/`useChallenges` fuera de `hooks/`: 0 resultados | 🟠 Alto |
| P7 | **Idioma mezclado**: UI en inglés, logros/retos en español | `useAchievements.ts:16` "Primeros Pasos" vs. README en inglés | 🟠 Alto |
| P8 | **Bundle 806 kB en un chunk**; ~35 de 49 componentes shadcn sin usar | Build output; `recharts`, `react-day-picker`, `embla`, `vaul`, `cmdk`, `react-hook-form`, `zod`, `date-fns` con 0 usos fuera de `ui/` | 🟡 Medio |
| P9 | **Sin tests** en un producto cuyo núcleo es un intérprete | 0 archivos de test | 🟡 Medio |
| P10 | **Sin analítica** — ◐ parcialmente resuelto 2026-09-02: ya sabrás cuántos entran; sigues sin saber qué escriben ni dónde abandonan | — | 🟡 Medio |
| P11 | **Sin LICENSE ni CONTRIBUTING** pese a anunciarlos | `ls LICENSE*` → no existe | 🟡 Medio |
| P12 | **`FooterSection` importado y nunca renderizado** | `Index.tsx:4` vs. JSX | 🟢 Bajo |
| P13 | **SPA en GH Pages sin fallback 404.html**: cualquier deep link rompe | `BrowserRouter basename="/terminal-playground"` sin `404.html` | 🟢 Bajo (crítico cuando añadas rutas) |
| P14 | **Móvil hostil**: `user-scalable=no`, layout `lg:` de 3 columnas, `useIsMobile` sin usar | `index.html:5`, `MainInterface.tsx:42` | 🟡 Medio |
| P15 | **Sin estado compartible**: no puedes enlazar a una lección o a un reto concreto | Ruta única `/` | 🟡 Medio (bloquea distribución) |

---

## 2. El diagnóstico estratégico

Tienes **un motor excelente envuelto en un producto a medio construir, entregado en una versión de hace un año**.

La distancia entre "lo que el código puede hacer" y "lo que un visitante experimenta" es enorme, y esa distancia explica por sí sola las 5 estrellas. Nadie ha visto todavía la versión buena.

Hay además una decisión estratégica que aún no has tomado, y que condiciona todo lo demás:

> **¿Terminal Playground es un curso, o es un componente?**

- **Como curso** (lo que aparenta hoy) compites con Linux Journey, KodeKloud, Labex, OverTheWire y 200 tutoriales de YouTube. El contenido es el producto, y el contenido es caro de producir y fácil de copiar.
- **Como componente** (lo que el código realmente es) compites con... casi nadie. Un shell POSIX embebible que corre en el navegador, sin backend, sin WASM pesado, sin contenedores, con ~235 kB gzip, y con un contrato de comandos extensible.

**Mi recomendación: ambos, en este orden — el curso es el escaparate, el componente es el negocio.** La web pública demuestra el motor; el motor es lo que se licencia y se vende. Es la estrategia de Monaco/CodeMirror, de Sandpack (CodeSandbox), de WebContainers (StackBlitz): *la demo es gratis y espectacular, la integración es el producto*.

---

## 3. Análisis competitivo

| Producto | Qué hace | Modelo | Su debilidad = tu hueco |
|:---|:---|:---|:---|
| **Killercoda / Katacoda (†)** | Escenarios con contenedores reales | Freemium + B2B a vendors | Requiere backend; Katacoda murió al cerrar O'Reilly la infraestructura. **Coste por sesión.** |
| **KodeKloud** | Cursos DevOps + labs reales | Suscripción ~$20-40/mes | Caro, pesado, orientado a certificación. **Cero fricción no es su fuerte.** |
| **Labex / Play with Docker** | Labs en VM real | Freemium / gratis (Docker) | Sesiones limitadas por tiempo, colas, latencia. |
| **Linux Journey** | Texto didáctico excelente | Gratis / donaciones | **No tiene terminal.** Solo lectura + quiz. |
| **OverTheWire / cmdchallenge** | Retos por SSH | Gratis | Barrera alta, sin onboarding, sin progreso visual. |
| **JSLinux / WebVM / v86** | Linux real en WASM | Demo técnica | 50-100 MB de descarga, lento, **sin capa pedagógica**. |
| **iximiuz Labs** | Labs de contenedores muy buenos | Suscripción | Nicho avanzado, no principiantes. |
| **Terminal Playground** | Shell simulado + lecciones | Gratis, sin cuenta | **Coste marginal 0, arranque instantáneo, embebible.** |

### Tu ventaja competitiva real, en una frase

> **Es el único entorno de práctica de línea de comandos que arranca en menos de un segundo, no pide registro, no cuesta nada por usuario y se puede incrustar en la documentación de cualquiera con una etiqueta `<script>`.**

Eso no lo tiene ninguno de los de arriba. Killercoda no puede regalarlo (le cuesta CPU); WebVM no puede hacerlo ligero; Linux Journey no tiene motor.

### Tu desventaja, dicha sin rodeos

Es una **simulación**, no Linux real. Un usuario avanzado encontrará el borde en 5 minutos (`tail -f` no sigue, `vim` no tiene modos reales, `curl` devuelve URLs mockeadas — todo documentado en tu propio `.context/state/STATE.md`). **La respuesta no es perseguir el realismo total, es elegir el segmento donde la simulación es una ventaja**: principiantes absolutos, onboarding corporativo, y demos embebidas donde lo que importa es que *funcione siempre igual*, no que sea un kernel.

Un lab real es no determinista y puede romperse. Una simulación es reproducible al 100% — y eso, para evaluar y para incrustar en documentación, es una **feature**, no un defecto. Véndelo así.

---

## 4. Posicionamiento propuesto

### 4.1 Posicionamiento público (la web)

**Actual:** "Interactive browser-based terminal simulator. Learn core technology CLI commands without local setup via guided lessons."
→ Correcto pero genérico. "Learn X interactively" es el eslogan de 500 proyectos.

**Propuesto:**

> ## Rompe el terminal. Aquí no pasa nada.
> **El único sandbox de Linux y Docker que abre al instante, sin registro, sin instalar y sin servidor.** Escribe `rm -rf /` y mira qué pasa.

El diferenciador emocional es **el permiso para equivocarse**, no "aprender comandos". El miedo es la razón real por la que un principiante no abre una terminal. Vende el antídoto al miedo, no el temario.

**Jerarquía de la home (reemplaza la actual, que empieza con 6 tarjetas de features antes de dejar tocar nada):**

1. **La terminal, viva, a pantalla completa, con el cursor parpadeando.** Sin scroll previo. Sin tarjetas. Sin héroe. El producto ES el héroe.
2. Un prompt sutil: `Escribe 'ls' para empezar` — que desaparece a la primera tecla.
3. El panel de lecciones **colapsado a la derecha**, se abre cuando el usuario lo pide.
4. Todo lo demás (features, GitHub, footer) **debajo del pliegue**.

Regla: **tiempo hasta la primera tecla escrita < 3 segundos.** Hoy es ~15s de scroll y lectura.

### 4.2 Posicionamiento técnico (el paquete)

> **`@terminal-playground/core`** — Un shell POSIX en el navegador, en 40 kB. Sin backend, sin WASM, sin contenedores.
> `npm i @terminal-playground/core`

Público: autores de documentación técnica, DevRel de herramientas CLI, plataformas de cursos, bootcamps, autores de libros técnicos con web.

### 4.3 Naming y dominio

`joegsuero.github.io/terminal-playground` **no es una marca**. Es una URL de proyecto personal, y perjudica en tres frentes: SEO, credibilidad B2B y compartibilidad. Registra un dominio propio (`terminalplayground.dev`, `trysh.dev`, `sandbox.sh` o similar, ~$12/año) y apúntalo a Pages. Es el segundo mejor euro que puedes gastar después del deploy.

---

## 5. Plan de producto

### Fase 0 — "Dejar de sangrar" (Semana 1, ~8 h de trabajo)

Nada de esto es features. Es reparar la brecha entre tu código y tus usuarios.

| # | Estado | Acción | Detalle | Tiempo |
|:--|:--|:---|:---|:---|
| 0.1 | ✅ Hecho | **`yarn deploy` AHORA** | **Desplegado el 2026-09-01.** `gh-pages` pasó de 2025-08-11 a hoy. Verificado contra el remoto: bundle nuevo, `404.html` y `.nojekyll` publicados. | 10 min |
| 0.2 | 🫵 Tuyo | **Cerrar issue #1** | Comenta que ya está corregido y desplegado, agradece a `@woolbros` y a `@Aj-vrod`. **Un mantenedor que responde convierte a un curioso en contribuidor.** | 10 min |
| 0.3 | 🔀 Descartado | ~~**GitHub Action de deploy automático**~~ | **Decisión 2026-09-01: no hay CI.** Deploy manual con `yarn deploy` desde `gh-pages`. En su lugar, `predeploy` ejecuta lint + tests + build como puerta de calidad local. | — |
| 0.4 | ✅ Hecho | **Añadir `LICENSE` (MIT)** | Lo prometes en el README y no está. Sin licencia, ninguna empresa puede tocarlo. | 5 min |
| 0.5 | ✅ Hecho | **`404.html` = `index.html`** | Prepara Pages para rutas profundas (bloquea toda la Fase 2). | 15 min |
| 0.6 | ◐ Parcial | **Analítica sin cookies** — Cloudflare Web Analytics | **Cableado el 2026-09-02, falta el token.** Da visitas, referrers, países, dispositivos y Core Web Vitals. **No da los cuatro eventos del embudo**: Cloudflare no soporta eventos personalizados. Ver nota abajo. | 1 h |
| 0.7 | ✅ Hecho | **Renderizar `FooterSection`** y borrar el import muerto | | 5 min |
| 0.8 | ✅ Hecho | **Unificar idioma a inglés** en `useAchievements.ts` y `useChallenges.ts` | | 30 min |
| 0.9 | ✅ Hecho | **Tests del motor** (Vitest) para `shell.ts` + `vfs.ts` + 10 comandos clave | Un intérprete sin tests se rompe en silencio. Empieza por los casos del issue #1 como regresión. | 3 h |

**Criterio de salida:** producción == `main`, issue #1 cerrado, y datos entrando.

#### Registro de avance — 2026-09-01

Cuatro commits en `main` (`318989f`, `113ea56`, `e7a30f0`, `7eaa9e6`), pusheados a `origin/main` y desplegados a producción.

**Estado de las tres puntas: `main` local == `origin/main` == lo que sirve `gh-pages`.** Es la primera vez desde agosto de 2025 que coinciden.

Hecho en esta tanda:

- **0.1 — Desplegado.** Se acabaron los ~12 meses de desfase. El fix del issue #1 (`writeRedirect`) está por fin en producción, igual que el motor reescrito, xterm.js, tmux y los editores. Comprobado en el remoto, no solo en la salida del comando: `origin/gh-pages` contiene el bundle nuevo, `404.html` e `.nojekyll`.
- **0.3 — Deploy: se mantiene manual, por decisión explícita.** Se descartó la GitHub Action para no gastar minutos de Actions. A cambio, la puerta de calidad se movió al propio script: `predeploy` ahora es `lint && test:run && build`, así que `yarn deploy` no publica nada si el lint falla o si un test se rompe. Sigue publicando `dist/` a la rama `gh-pages`, sin tocar la configuración de Pages.
- **0.4 — `LICENSE`.** MIT, el que el README ya prometía. Añadido también `CONTRIBUTING.md` (P11), que el README enlazaba comentado.
- **0.5 — `404.html`.** Plugin `spa-404-fallback` en `vite.config.ts` que copia `dist/index.html` a `dist/404.html` en cada build. Desbloquea las rutas profundas de la Fase 2 sin trabajo manual.
- **0.7 — `FooterSection`.** Renderizado bajo `MainInterface` en `Index.tsx`.
- **0.8 — Idioma.** `useAchievements.ts` y `useChallenges.ts` pasados a inglés (títulos, descripciones y pistas). Ya no queda texto en español en la UI.
- **0.9 — Tests del motor.** Vitest + **107 tests** sobre `shell.ts` (21), `vfs.ts` (28) y `ShellSession.ts` (58), incluyendo la suite de regresión del issue #1. `yarn test` / `yarn test:run`.

Bug encontrado y corregido gracias a los tests (no estaba en el plan):

- **`&>` perdía stderr.** Con `&> f`, stdout y stderr apuntan al mismo `Redirect`; stderr se escribía primero y después el stdout vacío truncaba el archivo. El mismo fallo hacía que en un pipeline con `2> f` solo sobreviviera el stderr de la última etapa. `ShellSession.runPipeline` lleva ahora un registro de los ficheros ya escritos en el pipeline: la primera escritura trunca y las siguientes añaden. Cubierto por 4 tests nuevos.

Extra: corregidos los 4 errores de ESLint preexistentes (`command.tsx`, `textarea.tsx`, `tailwind.config.ts`), necesarios para que `predeploy` pueda usar el lint como puerta. `yarn lint` → 0 errores, 7 warnings.

La puerta funcionó en el deploy real: lint + 107 tests + build corrieron antes de publicar.

Pendiente:

- **0.2 — Cerrar issue #1** — lo respondes tú; es un mensaje público desde tu cuenta y ahí tu voz vale más. Ya es cierto que está *corregido y desplegado*. Nota para el comentario: además del `echo > archivo` original, hoy se corrigió que `&>` perdía stderr.
- **0.6 — Analítica** — hay que elegir proveedor y crear la cuenta antes de poder insertar el snippet.
- **0.13 — Dominio propio** — compra y DNS.

**Criterio de salida de la Fase 0: cumplido a medias.** Producción == `main` ✅. Faltan el issue cerrado y los datos entrando.

#### Registro de avance — 2026-09-02 (b): analítica

**0.6 — Cloudflare Web Analytics cableado.** Elegido por gratuito, sin cookies y sin banner de consentimiento. El beacon se inyecta desde `CloudflareAnalytics.tsx` y **solo si `VITE_CF_BEACON_TOKEN` está definido**; sin token no se inyecta nada y, comprobado, el minificador ni siquiera incluye el código en el bundle. Dev, tests y forks no envían nada.

**Razón para hacerlo ahora y no después del rediseño:** sin línea base no se puede saber si un rediseño funcionó. Instrumentar después convierte el resultado en opinión.

**Límite que hay que tener presente:** Cloudflare Web Analytics **no soporta eventos personalizados**, así que los cuatro eventos que pide este plan (`first_command`, `lesson_started`, `lesson_completed`, `error_command`) **no se están midiendo**. Se obtienen visitas, referrers, países, dispositivos y Core Web Vitals — suficiente para saber si entra gente y de dónde, insuficiente para saber dónde abandonan. Cuando el embudo importe, hay que pasar a Umami o Plausible; el cambio está aislado en `src/lib/analytics.ts`.

**Pendiente tuyo:** crear el sitio en el panel de Cloudflare (Analytics & Logs → Web Analytics → Add a site), copiar el token a `.env.local`, y desplegar. Sin ese paso la analítica está cableada pero apagada.

Extra: `.gitignore` no cubría `.env.local` ni `.env.*.local`. Corregido.

#### Registro de avance — 2026-09-02 (a) — Fase 1.2: activar lo que ya existe

**🔥 5 — Logros y retos diarios, renderizados.** P6 resuelto. Los dos hooks tenían 0 imports fuera de `hooks/`: estaban escritos y muertos. Ahora están vivos y, sobre todo, **conectados a una fuente de datos** — que era el agujero real: `updateStats`, `unlockAchievement` y `updateStreak` del store tampoco se llamaban nunca desde ninguna parte, así que los 9 logros eran inalcanzables por construcción.

Lo hecho:

- **Núcleo puro nuevo** en `src/lib/achievements.ts` y `src/lib/challenges.ts`: catálogo, reglas de desbloqueo y selección del reto del día, sin React ni almacenamiento. Respeta la regla de que `src/lib/` no importa React, y por eso es testeable.
- **`commandStatDeltas` usa el parser real** (`parseCommandLine`) en vez de expresiones regulares, así que `echo "a | b"` no cuenta como pipe y `echo "a > b"` no cuenta como archivo creado.
- **Reto diario de verdad.** `challengeForDay` es determinista por fecha: mismo día, mismo reto para todo el mundo, y avanza uno por día sin repetir hasta agotar el catálogo. Antes era un índice en memoria que se reiniciaba en cada recarga.
- **Una sola fuente de verdad.** Los tres `localStorage` paralelos (`terminal-achievements`, `terminal-challenges` y `terminal-storage`) son ahora solo el store de Zustand, con `version: 1` y una migración que recupera los logros de un usuario que vuelva, desde ambos formatos antiguos.
- **Cableado**: `ReadlineShell` expone `onCommand(line, success, cwd)` → `TmuxTerminal` → `recordCommand` del store. Sirve para Linux y Docker, porque ambos comparten el mismo multiplexor.
- **UI**: `AchievementToaster` (toasts vía `sonner`, escalonados) montado en `App.tsx`, y `DailyChallengeCard` (reto + pistas progresivas + rejilla de logros + racha) sobre la rejilla principal en `MainInterface`.
- **59 tests nuevos** (total **166**): `achievements.test.ts` (25), `challenges.test.ts` (10) y `terminalStore.test.ts` (24), este último cubriendo la migración, que es la parte cuyo fallo sería silencioso.

**No verificado en navegador.** La extensión de Chrome no estaba conectada en esta sesión, así que el comportamiento visual (que el toast aparezca, que la tarjeta se vea bien) está cubierto por tests de estado y por `tsc` + build, pero **no por una comprobación visual**. Conviene abrirlo con `yarn dev` antes de desplegar.

---

#### Registro de avance — 2026-12-21: rediseño «terminal first» (§4.1, §1.1 parcial, §1.3, §1.4)

Propuesta de diseño en `design/redesign/index.html` (tablero local, sin dependencias): diagnóstico, principios, tres direcciones (Workbench, Focus, Course) y la elegida —**Workbench**— pantalla a pantalla, con tokens. Implementada en la app:

- **La terminal es el héroe.** Pantalla completa (`100dvh`), foco al cargar, sin hero ni tarjetas de features. El mensaje de valor vive en el MOTD de cada sesión. Fuera `Header`, `HeroSection`, `FooterSection`, `MainInterface`, `ModeSelector`, `Tutorial/*` y `DailyChallengeCard`.
- **Bienvenida de primera visita** (`WelcomeDialog`): una tarjeta sobre la terminal visible, tres puntos y dos salidas — *Start typing* (Enter) o *Follow the first lesson*. Solo para quien nunca ejecutó un comando; `introSeen` en el store. En móvil, hoja inferior.
- **Entornos, no modos.** `src/lib/environments.ts` es el registro único (Linux, Docker; Git y Kubernetes como *soon*). El acento de cada entorno se aplica en tiempo de ejecución a `--primary`/`--ring` y al cursor de xterm. Añadir un CLI = una entrada + su motor.
- **Las lecciones validan (P5 resuelto, P4 a medias).** Nada se escribe por el usuario. `useLessonRunner` compara cada línea ejecutada con la del paso mediante `lessonCheck.commandMatches`, que pasa ambas por el parser real (comillas, espacios y barra final no importan). *Skip* avanza pero la lección no cuenta como completada. Los pasos validados se persisten en `lessonCursor`, así que recargar no los pierde. Sigue siendo validación del **comando**, no del **estado** (§1.1 pendiente).
- **Guía** plegable (Alt+G) con Learn · Daily · Progress. El reto diario se marca solo al ejecutar sus comandos.
- **Móvil** (§1.4): fila de teclas en pantallas táctiles (Tab, ^C, Esc, flechas, `|`, `>`, `-`, `/`, `~`), coach de una línea y guía como hoja. Quitado `user-scalable=no`.
- **Tokens nuevos** en `src/index.css`: neutros grafito, UI en sans del sistema, terminal en mono, color solo con significado. Sin fuentes web.

**Hallazgo: 15 pasos de Docker usan comandos que el motor no implementa** (`docker info`, `inspect`, `stats`, `volume create/inspect`, `network create/inspect`, `rmi`, `commit`, `save`, `load`, `tag`, y `$(...)` dentro de `docker`). Ya pasaba antes; no se notaba porque nada se validaba. Mitigado: un comando correcto cuenta aunque el simulador responda con error, y la guía lo dice. Las 10 lecciones de Linux se ejecutan enteras sin errores, y hay un test que lo fija.

Verificado en Chrome headless vía DevTools Protocol, tecleando: lección 1 completa, cambio de entorno, tema claro, About, bienvenida (Enter, Esc, ambos botones, recarga) y móvil con teclas táctiles. 182 tests, lint sin errores, build OK.

#### Registro de avance — 2026-12-21 (b): issues y simulador de Docker

Revisadas las issues de GitHub (las dos venían de versiones anteriores):

- **#1** «echo command does not create a file»: ya estaba resuelta y en producción desde el 1 de septiembre. Comentada y cerrada.
- **#5** «ping localhost»: era cierta. La lección 7 prometía «respuestas continuas (Ctrl+C para parar)» y el simulador daba siempre 3. Además `ping -c 4 google.com` tomaba `-c` como host, y todo resolvía a 127.0.0.1. Ahora `ping` entiende `-c N`, `-cN`, `-q`, IPs y dominios (resolución estable), da los errores reales y, sin `-c`, imprime 4 respuestas y una nota atenuada. La lección enseña `ping -c 4 localhost`. 8 tests.

**Simulador de Docker reescrito** para cerrar el hallazgo del rediseño (15 pasos con comandos sin implementar). Ahora las 12 lecciones se ejecutan de punta a punta sin un solo error sobre un daemon vacío, y `src/lib/docker.test.ts` lo fija junto con 30 comportamientos más. Detalle en `.context/logic/docker-commands.md`. Lo principal:

- Daemon vacío al empezar (antes traía `my-nginx` y `my-db` de demo, que chocaban con la lección 3). La clave pasa a `docker-engine-v2`.
- Comandos nuevos: `info`, `inspect` (`-f`), `stats`, `volume`, `network`, `rmi`, `tag`, `commit`, `save`, `load`, `create`, `restart`, `kill`, `port`, `system df|prune`, `container …`, `image …`, y `$(…)`, `&&` y `;` en el host.
- **Shell dentro del contenedor:** `docker run -it ubuntu bash` cambia el prompt a `root@<id>:/#`. Dentro funcionan `cat /etc/os-release`, `ls`, `cd`… `exit` o Ctrl+D vuelven al host; con `run` el contenedor se para, con `exec` no.
- Errores reales que enseñan: nombre en uso, puerto ocupado, imagen en uso al hacer `rmi`, *pull access denied*, Alpine sin `bash`, postgres sin contraseña.
- Las lecciones 5, 6, 7, 11 y 12 se reescribieron para que cada paso funcione y explique algo verdadero. Por ejemplo, la 6 ahora entra y sale de los contenedores, y la 12 ya no depende de lo que borra la 11.
- Las notas del simulador («un Docker real esperaría a Ctrl+C aquí») se pintan atenuadas, aparte de la salida del programa.

Verificado en Chrome headless tecleando en la terminal: ping, entrada y salida de un contenedor con Ctrl+D (el panel no se cierra) y nota de `stats`. 222 tests, lint sin errores, build OK.

#### Registro de avance — 2026-12-21 (c): salida en streaming

`ping` y `tail -f` ya se comportan como los reales: siguen imprimiendo hasta terminar o hasta **Ctrl+C**. Era la limitación de fondo de la issue #5.

- **`ping`**: una respuesta por segundo (`-i` cambia el intervalo). Con `-c N` se para solo tras N respuestas; sin `-c`, sigue hasta Ctrl+C, que imprime `^C` y las estadísticas de lo enviado.
- **`tail -f`** muestra en directo lo que se añade al fichero, también desde otro panel (`Ctrl+B %`, y `echo … >> log.txt` en el segundo panel). `-F` espera a que el fichero exista y avisa si desaparece; si se trunca, lo dice. Antes, `tail -f x` intentaba abrir un fichero llamado `-f`.
- **El motor**: nuevo `Command.follow` → `CommandStream { delay, tick, interrupt }`, que `ReadlineShell` ejecuta con temporizadores. Solo hay streaming si el comando va solo y hacia la pantalla: en un pipe, con redirección, dentro de `$(…)` o con algo detrás (`&&`), termina como antes. Detalle en `.context/logic/command-engine.md`.
- **Arreglado de paso**: `Ctrl+B o` (y las demás teclas tras el prefijo de tmux) escribía además la letra en el prompt.

Docker (`logs -f`, `stats`, `run` en primer plano) puede usar el mismo mecanismo; queda anotado en `STATE.md`. 19 tests nuevos (241 en total). Verificado en Chrome headless con dos paneles: `tail -f` en uno, `echo >>` en el otro, y `ping` cortado con Ctrl+C.

### Fase 1 — "Que el aprendizaje sea real" (Semanas 2-5)

Aquí se arregla P4/P5/P6: hoy el usuario **mira** una lección; debe **hacerla**.

#### 1.1 Motor de validación (la pieza central)

Cambia el modelo de datos de lección de "lista de comandos a mostrar" a "objetivos verificables contra el estado":

```ts
// src/types/types.ts
interface Task {
  id: string;
  prompt: string;              // "Crea un archivo llamado notes.txt con el texto 'hola'"
  hints: string[];             // se revelan progresivamente
  check: (ctx: CheckContext) => boolean;
  solution: string;            // se muestra tras N intentos o bajo demanda
}

interface CheckContext {
  fs: VirtualFileSystem;       // ← estado final, no el comando tecleado
  history: string[];
  lastStdout: string;
  lastExitCode: number;
  cwd: string;
}
```

**Principio no negociable: se valida el ESTADO RESULTANTE, no la cadena tecleada.** Si el objetivo es "crea `notes.txt` con 'hola'", debe valer `echo hola > notes.txt`, `printf`, `vim`, `cat > notes.txt`, o cualquier otra vía. Validar contra un string exacto enseña a memorizar; validar contra el estado enseña a resolver. Ya tienes toda la información necesaria expuesta en `ShellSession`.

- Sustituye "Try This Command" por **"Mostrar solución"** (con coste visible: rompe la racha, o marca la lección como "asistida").
- `Next` deja de completar la lección. La completa `check()`.
- Feedback inmediato: ✅ verde al cumplirse el objetivo, sin pulsar nada.

#### 1.2 Activar lo que ya tienes

- **Renderizar logros** (`useAchievements`) como toasts al desbloquearse — `sonner` ya está instalado y montado.
- **Renderizar el reto diario** (`useChallenges`) como tarjeta de entrada en la home. Es el mejor gancho de retorno que existe (Wordle, LeetCode daily) y ya está escrito.
- Migrar ambos hooks a `terminalStore` (Zustand+persist) para una única fuente de verdad; hoy hay tres sistemas de localStorage distintos (`terminal-achievements`, `terminal-challenges`, y el store).

#### 1.3 Onboarding de 60 segundos

Primer visitante: 5 objetivos encadenados, sin panel lateral, sin registro, dentro de la propia terminal. `pwd` → `ls` → `cd` → `cat` → `mkdir`. Al terminar: "Has ejecutado 5 comandos de Linux. Te quedan 49." Esa frase es la conversión.

#### 1.4 Móvil

Hoy es un layout `lg:` de 3 columnas con `user-scalable=no`. Una parte enorme del tráfico de descubrimiento (Reddit, X, LinkedIn) es móvil, y ahí el producto es inusable. No hace falta paridad: hace falta que la terminal ocupe la pantalla, con una **barra de teclas rápidas** (`Tab`, `|`, `>`, `-`, `/`, `Ctrl+C`, `↑`) sobre el teclado virtual. `useIsMobile` ya existe sin usar.

---

### Fase 2 — "Que sea compartible y encontrable" (Semanas 6-10)

Sin esto no hay crecimiento orgánico. Un producto de una sola URL sin estado no se puede compartir ni indexar.

- **Rutas reales**: `/linux/lesson/pipes`, `/docker/challenge/build`, `/playground?fs=<estado>`. Cada lección = una URL = una página indexable.
- **SEO programático**: una página por comando (`/commands/grep`) con explicación, ejemplos **y una terminal embebida ya cargada con el ejercicio de ese comando**. Son ~65 páginas generadas desde los módulos de `src/commands/` que ya contienen `name` y `description`. Esto es la fuente de tráfico de largo plazo: la gente busca "how to use grep" un millón de veces al mes, y tú puedes ser el único resultado *ejecutable*.
- **Compartir estado**: botón "Compartir mi sesión" que serializa el VFS + historial a la URL o a un gist. Cada sesión compartida es un enlace entrante.
- **Tarjetas OG dinámicas**: "Completé el módulo de Pipes en Terminal Playground" con imagen generada. Compartir progreso es el motor de crecimiento de Duolingo y de LeetCode.
- **`sitemap.xml`** (hoy no existe) y datos estructurados `Course`/`LearningResource` de schema.org.
- **Code splitting**: los 806 kB en un chunk penalizan Core Web Vitals, que penaliza el SEO que acabas de construir. Purga los ~35 componentes shadcn sin usar y sus dependencias (`recharts`, `react-day-picker`, `embla-carousel-react`, `vaul`, `input-otp`, `cmdk`, `react-hook-form`, `zod`, `@hookform/resolvers`, `date-fns`, `react-resizable-panels` — todas con **cero** usos fuera de `src/components/ui/`). Objetivo realista: **< 250 kB JS** para la ruta inicial, con xterm.js en carga diferida.

---

### Fase 3 — "Extraer el motor" (Semanas 10-16)

Aquí nace el producto vendible.

- **Extraer `src/lib` + `src/commands` a un paquete `@terminal-playground/core`** publicado en npm. La arquitectura ya lo permite: el motor es agnóstico de framework por diseño (documentado en tu propio ADR-001). Este es el trabajo mejor preparado del repo.
- **API pública mínima:**
  ```ts
  const sh = createShell({ fs: seedFileSystem, env, commands: [...customCommands] });
  sh.exec("ls -la");                  // → { stdout, stderr, exitCode }
  sh.on("state", (fs) => { ... });    // para validar objetivos
  ```
- **Componente `<TerminalPlayground scenario="..." />`** (React) + **web component** (`<terminal-playground>`) para que funcione en Docusaurus, MkDocs, Astro, Next, Hugo o un `<script>` suelto.
- **SDK de escenarios**: un JSON/YAML declarativo para definir lecciones, objetivos y filesystem inicial, sin escribir TypeScript. Esto abre las puertas a que otros creen contenido (y es lo que convierte el proyecto en plataforma).
- **Registro de comandos personalizados**: que una empresa pueda registrar `mycli deploy` con salidas simuladas. **Esta es la funcionalidad que se vende.**

---

## 6. Backlog priorizado

Puntuación de impacto y esfuerzo de 1 a 5. Prioridad = Impacto ÷ Esfuerzo.

| Prioridad | Tarea | Impacto | Esfuerzo | Fase |
|:---:|:---|:---:|:---:|:---:|
| 🔥 1 | ~~Desplegar `main` a producción~~ ✅ 2026-09-01 | 5 | 0,2 | 0 |
| 🔥 2 | Cerrar issue #1 + responder a los comentarios 🫵 | 4 | 0,2 | 0 |
| 🔥 3 | ~~GitHub Action de deploy~~ 🔀 Descartado — deploy manual con puerta `predeploy` | 5 | 0,5 | 0 |
| 🔥 4 | LICENSE ✅ + 404.html ✅ + analítica ◐ | 4 | 0,5 | 0 |
| 🔥 5 | ~~Renderizar logros y retos diarios (ya escritos)~~ ✅ 2026-09-02 | 4 | 0,5 | 1 |
| ⭐ 6 | Motor de validación por estado | 5 | 3 | 1 |
| ⭐ 7 | Onboarding de 60 s / terminal primero en la home | 5 | 2 | 1 |
| ⭐ 8 | ~~Tests del motor (Vitest)~~ ✅ 107 tests | 4 | 2 | 0 |
| ⭐ 9 | Móvil usable + barra de teclas | 4 | 2 | 1 |
| ⭐ 10 | Rutas por lección + estado compartible | 4 | 2 | 2 |
| ✅ 11 | SEO programático (~65 páginas de comandos) | 5 | 3 | 2 |
| ✅ 12 | Code splitting + purga de dependencias | 3 | 1,5 | 2 |
| ✅ 13 | Dominio propio | 3 | 0,3 | 0 |
| ✅ 14 | Extraer `@terminal-playground/core` a npm | 5 | 4 | 3 |
| ✅ 15 | Web component embebible | 5 | 3 | 3 |
| 📦 16 | SDK declarativo de escenarios | 4 | 3 | 3 |
| 📦 17 | Comandos personalizados por cliente | 5 | 3 | 3 |
| 📦 18 | Modos nuevos: `git`, `kubectl`, `sql`, `vim` | 4 | 4 c/u | 4 |

**`git` debería ser el siguiente modo, no `kubectl`.** El mercado de "no entiendo git" es 10 veces mayor que el de Kubernetes, el modelo mental (grafo de commits) se visualiza espectacularmente en un panel lateral, y es el terreno donde "romper cosas sin miedo" tiene más valor emocional. Es tu mejor oportunidad de contenido viral.

---

## 7. Monetización

### Marco honesto

Con 5 estrellas, ~0 tráfico medido y 0 forks, **el proyecto no tiene todavía un activo monetizable en forma de audiencia**. Lo que sí tiene es un **activo técnico** (el motor) que es vendible *antes* de tener audiencia, porque se vende B2B, uno a uno.

Por eso el orden correcto es: **primero licencias/servicios B2B (no requieren volumen), después producto de consumo (requiere volumen)**.

### Ordenados por viabilidad real para ti, hoy

#### 🥇 A. Licencia de incrustación para empresas de herramientas CLI *(el mejor camino)*

**Qué vendes:** "Pon un `Prueba nuestro CLI` ejecutable dentro de tu documentación. Sin backend, sin cuentas, sin coste por usuario. Funciona en tu Docusaurus con dos líneas."

**Por qué funciona:** toda empresa con un CLI (Supabase, Railway, Turso, Deno, Bun, Fly.io, Neon, Vercel, cualquier startup de infra) tiene el mismo problema: **el `npm install -g` de su quickstart es el punto de mayor abandono del embudo**. Un terminal ejecutable en la página de docs, que simula su CLI con salidas reales, elimina ese abandono. Es DevRel puro y tiene presupuesto asignado.

**Precio:** $200-500/mes por producto, o $2.000-6.000 de licencia perpetua + implantación. Alternativa de mayor margen: **$3.000-8.000 por construir el escenario a medida** (tú escribes los módulos de comandos simulados de su CLI) + mantenimiento anual.

**Por qué es el mejor camino:** un solo cliente supera lo que 10.000 visitantes te darían en anuncios, no requiere tráfico, y el trabajo de implantación mejora el motor para todos.

**Cómo empezar:** cuando tengas la Fase 3 lista, construye **una demo no solicitada** del CLI de una startup pequeña que admires y envíasela a su DevRel. Una demo funcional convierte infinitamente mejor que un email.

#### 🥈 B. Open core: motor MIT + plataforma de autoría de pago

- **Gratis / MIT:** el motor, los comandos, el componente. Esto genera adopción, y la adopción genera prospectos.
- **De pago (SaaS, $19-49/mes):** editor visual de escenarios, analítica de aprendizaje (dónde se atascan los alumnos), progreso multi-usuario, marca blanca, exportación de resultados.
- **Cliente:** creadores de cursos, bootcamps, formadores independientes, autores técnicos.

Es el modelo de Sandpack/CodeSandbox y de Tabby/Warp. Encaja perfectamente con tu arquitectura.

#### 🥉 C. B2B: onboarding técnico corporativo

Empresas que incorporan juniors o perfiles no técnicos que necesitan CLI básica. Vendes un **entorno de práctica reproducible y auditable** (lo que un contenedor real no te da fácilmente): quién completó qué, con qué errores.

**Precio:** $500-2.000/mes por equipo, o por asiento ($5-10/usuario/mes). Ciclo de venta largo, pero es el ingreso más estable. Aquí la simulación determinista es una **ventaja de cumplimiento**, no una limitación.

#### 4. Suscripción de consumo (freemium)

**Gratis:** todos los comandos, todos los modos base, retos diarios.
**Pro ($4-6/mes):** rutas de aprendizaje avanzadas (git, kubectl, sql), certificados de finalización, seguimiento entre dispositivos (requiere cuentas → requiere backend), modo examen cronometrado, temas del terminal.

⚠️ **Realismo:** con conversión típica de freemium educativo (1-3%), necesitas ~20.000 usuarios activos mensuales para generar ~$500/mes. **No priorices esto hasta después de la Fase 2.** Además rompe el "zero-backend", que es tu ventaja de coste.

#### 5. Patrocinio / GitHub Sponsors

Bajo esfuerzo, bajo retorno ($0-100/mes a esta escala), pero **activa GitHub Sponsors y el botón FUNDING.yml ya**: cuesta 10 minutos y es señal de proyecto vivo.

#### 6. Contenido y afiliación

Los ~65 artículos de SEO programático (Fase 2) admiten enlaces afiliados a libros, cursos y hosting. Ingreso pasivo pequeño ($50-300/mes con tráfico decente) pero **no contamines la experiencia del producto con anuncios**: el "sin registro, sin fricción" es tu marca, y los anuncios la destruyen.

### Qué NO hacer

- ❌ Muro de pago en los comandos básicos. Mata la viralidad que aún no tienes.
- ❌ Registro obligatorio antes de tocar la terminal. Tu ventaja #1 es "cero fricción"; pedir email la elimina.
- ❌ Anuncios display. Ingreso ínfimo, daño de marca alto.
- ❌ Perseguir Linux "real" con WASM. Compites con WebVM en su terreno, pierdes tu ventaja de peso y arranque, y multiplicas el coste de mantenimiento.

### Secuencia recomendada

```
Mes 1-2:  Desplegar, validar, medir. Ingresos: $0. Objetivo: que el producto exista.
Mes 3-4:  Distribuir (SEO, Show HN, Reddit, dev.to). Sponsors activo. Ingresos: ~$0-50.
Mes 5-6:  Publicar el motor en npm. Demo no solicitada a 5 empresas. Ingresos: primer cliente B2B.
Mes 7-12: 2-4 clientes de incrustación + SaaS de autoría en beta. Objetivo: $1.000-3.000/mes.
```

---

## 8. Distribución (sin esto, nada de lo anterior importa)

Ordenado por relación resultado/esfuerzo:

1. **Show HN / r/linux / r/commandline / r/devops** — pero **solo después de la Fase 1**. Tienes un tiro. Lanzar hoy, con la versión desplegada rota, quema el cartucho.
2. **Contenido "ejecutable"**: escribe "Los 20 comandos de Linux que de verdad usas" en dev.to / Hashnode / LinkedIn, con **la terminal embebida en cada sección**. Ese formato no lo tiene nadie y es intrínsecamente compartible.
3. **SEO programático** (§Fase 2). El más lento y el más duradero.
4. **Contribuye a listas**: `awesome-linux`, `awesome-devops`, `awesome-learning`, `free-programming-resources`. Alto retorno, esfuerzo mínimo.
5. **Profesores y bootcamps**: un email a 30 formadores de bootcamp ofreciendo la herramienta gratis a cambio de feedback. Consigue usuarios reales, testimonios y los primeros prospectos B2B.
6. **Convierte cada issue en relación.** Con 5 estrellas y 2 personas comentando, **cada persona vale un 40% de tu comunidad**. Respóndeles hoy.

---

## 9. Métricas

**Fase 0-1 (¿funciona?)**
- Tiempo hasta la primera tecla escrita (objetivo < 15 s)
- % de visitantes que ejecutan ≥ 1 comando (objetivo > 60%)
- % que ejecuta ≥ 10 comandos (objetivo > 25%)
- Tasa de finalización de la primera lección (objetivo > 40%)
- **Comandos fallidos más frecuentes** ← tu mejor fuente de roadmap: cada `command not found` es una petición de función

**Fase 2 (¿crece?)**
- Visitantes únicos mensuales, % orgánico
- Retorno a 7 días (objetivo > 15%)
- Enlaces compartidos generados
- Estrellas/mes, forks, contribuidores externos

**Fase 3 (¿es negocio?)**
- Descargas npm del motor
- Sitios que incrustan el componente
- Conversaciones B2B iniciadas → cerradas
- MRR

---

## 10. Riesgos

| Riesgo | Probabilidad | Mitigación |
|:---|:---:|:---|
| **Se acumula otra vez deuda de deploy** | Alta (ya pasó) | Sin CI, la mitigación es disciplina: `yarn deploy` después de cada cambio visible para el usuario (documentado en `CONTRIBUTING.md`). El riesgo sigue vivo — reconsidera la Action si vuelve a pasar. |
| El realismo de la simulación se queda corto y frustra | Media | Segmentar en principiantes; documentar límites explícitamente; mensaje honesto ante comandos no soportados con enlace a "solicitar comando". |
| Mantener 65+ comandos en solitario no escala | Alta | Tests (0.9) + `CONTRIBUTING.md` + plantilla de "añadir un comando" en 15 min. Convierte usuarios en contribuidores. |
| Killercoda/KodeKloud lanzan algo gratis y ligero | Baja | Su modelo de costes se lo impide. Tu foso es económico, no técnico. |
| Falta de tiempo del mantenedor único | Alta | Prioriza brutalmente la Fase 0. Son 8 horas que multiplican por 10 el valor de lo ya construido. |
| Nadie paga por un simulador | Media | Valida con **una** demo no solicitada antes de construir el SaaS. No construyas facturación antes del primer "sí". |

---

## 11. Los próximos 7 días

Si solo haces esto, ya habrás multiplicado el valor del proyecto:

- [ ] **Día 1** — `yarn deploy`. Verifica que `echo "Hello World" > hello.txt` funciona en producción. Cierra el issue #1 mencionando a `@woolbros` y `@Aj-vrod`.
- [ ] **Día 2** — GitHub Action de deploy en cada push a `main`. Añade `LICENSE`, `404.html`, `FUNDING.yml`.
- [ ] **Día 3** — Analítica (Plausible/Umami). Eventos: `first_command`, `command_not_found`, `lesson_completed`.
- [ ] **Día 4** — Renderiza logros y retos diarios (ya están escritos, solo hay que importarlos). Unifica el idioma a inglés.
- [ ] **Día 5** — Reordena la home: terminal a pantalla completa arriba, todo lo demás debajo.
- [ ] **Día 6** — Vitest + tests de regresión de redirecciones y pipes.
- [ ] **Día 7** — Escribe el `CONTRIBUTING.md` con la guía "añade un comando en 15 minutos". Compra el dominio.

Después de esa semana, el proyecto pasa de "demo personal desactualizada" a "producto vivo, medido y mantenido". Todo lo demás de este documento se construye sobre eso.

---

## Anexo — Resumen de evidencias

- `gh-pages` HEAD: `ec575e5` — *Mon Aug 11 11:05:52 2025*
- `main` HEAD: `1ee3bb6` — *Sun Jul 5 10:49:36 2026*
- Issue #1 abierto 2026-02-18 por `@woolbros`; comentario de `@Aj-vrod` 2026-08-20 pidiendo el rollout
- Corrección de redirecciones presente en `src/lib/ShellSession.ts:387` (`writeRedirect`)
- `useAchievements` / `useChallenges` / `DAILY_CHALLENGES`: 0 importaciones fuera de `src/hooks/`
- Completado de lección sin validación: `src/components/Tutorial/TutorialBase/TutorialBase.tsx:44-58`
- Inyección de comando por el usuario: `src/components/Tutorial/TutorialBase/LessonAccordion.tsx:33`
- Build verificado: 1812 módulos, `index.js` 806,01 kB (gzip 234,88 kB), un solo chunk
- 49 componentes en `src/components/ui/`, 14 referenciados fuera de esa carpeta
- Dependencias con 0 usos fuera de `ui/`: `recharts`, `react-day-picker`, `embla-carousel-react`, `vaul`, `input-otp`, `cmdk`, `react-hook-form`, `zod`, `@hookform/resolvers`, `date-fns`, `react-resizable-panels`
- Sin `.github/`, sin `LICENSE`, sin `CONTRIBUTING.md`, sin tests, sin `sitemap.xml`
