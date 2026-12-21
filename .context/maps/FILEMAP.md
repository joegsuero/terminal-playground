---
tipo: mapa
status: estable
ultima_sincronizacion: 2025-04-27
---

# Mapa del Repositorio

> Leyenda: ⚠️ CORE (no tocar sin avisar) | 🔒 STABLE (cambios raros) | 🚧 IN_PROGRESS

## src/

### commands/
Simulación de comandos Linux y Docker. Cada comando es un módulo independiente.

```
commands/
├── linux/
│   ├── index.ts           # Exporta todos los comandos Linux 🔒 STABLE
│   ├── ls.ts              # Listado con flags -l, -a, colores ⚠️ CORE
│   ├── cd.ts              # Cambio de directorio ⚠️ CORE
│   ├── cat.ts             # Visualización de archivos 🔒 STABLE
│   ├── mkdir.ts           # Crear directorios 🔒 STABLE
│   ├── rm.ts              # Eliminar archivos/directorios 🔒 STABLE
│   ├── cp.ts              # Copiar archivos 🔒 STABLE
│   ├── mv.ts              # Mover/renombrar 🔒 STABLE
│   ├── touch.ts           # Crear archivos vacíos 🔒 STABLE
│   ├── echo.ts            # Imprimir texto 🔒 STABLE
│   ├── grep.ts            # Búsqueda con regex 🔒 STABLE
│   ├── find.ts            # Buscar archivos 🔒 STABLE
│   ├── chmod.ts           # Permisos (simulado) 🔒 STABLE
│   ├── ps.ts              # Procesos simulados 🔒 STABLE
│   ├── kill.ts            # Terminar procesos 🔒 STABLE
│   ├── nano.ts            # Editor simulado 🔒 STABLE
│   ├── vim.ts             # Editor vim básico 🔒 STABLE
│   ├── curl.ts            # HTTP simulado 🔒 STABLE
│   ├── wget.ts            # Descargas simuladas 🔒 STABLE
│   ├── ssh.ts             # Conexión SSH simulada 🔒 STABLE
│   ├── [40+ más...]        # Comandos adicionales Linux 🔒 STABLE
│   └── types.ts             # Tipos base para comandos 🔒 STABLE
├── docker/
│   ├── index.ts           # Exporta comandos Docker
│   ├── run.ts             # docker run simulado 🔒 STABLE
│   ├── ps.ts              # Listar contenedores 🔒 STABLE
│   ├── images.ts          # Listar imágenes 🔒 STABLE
│   ├── exec.ts            # Ejecutar en contenedor 🔒 STABLE
│   ├── logs.ts            # Ver logs simulados 🔒 STABLE
│   ├── build.ts           # docker build 🔒 STABLE
│   ├── compose.ts         # docker-compose 🔒 STABLE
│   ├── stop.ts            # Detener contenedores 🔒 STABLE
│   ├── rm.ts              # Eliminar contenedores 🔒 STABLE
│   ├── rmi.ts             # Eliminar imágenes 🔒 STABLE
│   └── pull.ts            # Descargar imágenes 🔒 STABLE
├── useLinuxCommands.ts    # Hook para acceso a comandos Linux 🔒 STABLE
└── useDockerCommands.ts   # Hook para acceso a comandos Docker 🔒 STABLE
```

### components/
UI desacoplada de la lógica de negocio. Referencia visual: `design/redesign/index.html`.

```
components/
├── Workbench/
│   ├── TopBar.tsx           # Marca, pestañas de entorno (soon incl.), racha, guía, tema ⚠️ CORE
│   ├── AboutDialog.tsx      # Propuesta de valor + atajos de teclado
│   └── FirstRunHint.tsx     # Chip "type ls" de primera visita
├── Guide/
│   ├── GuidePanel.tsx       # Pestañas Learn · Daily · Progress ⚠️ CORE
│   ├── LearnTab.tsx         # Paso actual con validación en vivo + lista de lecciones
│   ├── DailyTab.tsx         # Reto diario, validado al ejecutar sus comandos
│   ├── ProgressTab.tsx      # Lecciones por entorno, estadísticas, logros
│   └── MobileCoach.tsx      # Guía plegada en una línea (pantallas estrechas)
├── Terminal/
│   ├── TerminalBase.tsx     # Marco mínimo de la terminal
│   ├── TmuxTerminal.tsx     # xterm.js + paneles tmux + barra de estado ⚠️ CORE
│   ├── xtermTheme.ts        # Paleta xterm (espejo de los tokens de index.css)
│   ├── KeyBar.tsx           # Fila de teclas en pantallas táctiles
│   ├── EditorOverlay.tsx    # vim/nano
│   ├── types.ts             # Props comunes de las terminales de entorno
│   ├── LinuxTerminal.tsx    # Terminal Linux ⚠️ CORE
│   └── DockerTerminal.tsx   # Terminal Docker ⚠️ CORE
├── Gamification/
│   └── AchievementToaster.tsx # Toasts de logros
└── ui/                      # Componentes Shadcn/ui 🔒 STABLE
```

### pages/
Páginas de la aplicación (SPA con React Router).

```
pages/
├── Index/
│   └── Index.tsx            # Workbench: terminal a pantalla completa + guía ⚠️ CORE
└── NotFound.tsx             # Página 404 🔒 STABLE
```

### store/
Gestión de estado global con Zustand.

```
store/
└── terminalStore.ts         # Estado global persistente ⚠️ CORE
```

Estado gestionado:
- `linuxHistory` / `dockerHistory` — Historial de comandos por modo
- `linuxProgress` / `dockerProgress` — Lecciones completadas
- `stats` — Métricas de uso (comandos, archivos, etc.)
- `achievements` — Logros desbloqueados
- `streak` / `lastVisit` — Racha diaria

### data/
Contenido educativo estático.

```
data/
├── linuxLessons.ts          # 15+ lecciones de Linux 🔒 STABLE
└── dockerLessons.ts         # 10+ lecciones de Docker 🔒 STABLE
```

### types/
Definiciones TypeScript globales.

```
types/
└── types.ts                 # Tipos core del proyecto 🔒 STABLE
```

Tipos clave:
- `Command` — Interface para todos los comandos
- `TerminalLine` — Línea de salida (comando/output/error)
- `TerminalSegment` — Fragmento coloreado
- `Lesson` — Estructura de una lección
- `DockerContainer` / `DockerImage` — Entidades Docker

### hooks/
Custom hooks React.

```
hooks/
├── useLessonRunner.ts       # Lección/paso actual y validación de cada ejecución ⚠️ CORE
├── useAchievements.ts       # Vista de logros sobre el store
├── useChallenges.ts         # Vista del reto diario sobre el store
├── useMediaQuery.ts         # Media query reactiva
└── [otros...]
```

### lib/
Motor y lógica pura (sin React).

```
lib/
├── environments.ts          # Registro de entornos (Linux, Docker, Git/K8s soon) y acentos ⚠️ CORE
├── lessonCheck.ts           # ¿El comando ejecutado es el que pide el paso? (vía el parser)
├── utils.ts                 # Funciones utilitarias (cn, etc.) 🔒 STABLE
└── [otros...]
```

---

## Archivos de Configuración

| Archivo | Rol |
|:---|:---|
| `vite.config.ts` | Configuración Vite + aliases 🔒 STABLE |
| `tailwind.config.ts` | Configuración Tailwind + tema 🔒 STABLE |
| `tsconfig.json` | Paths y opciones TypeScript 🔒 STABLE |
| `components.json` | Configuración Shadcn/ui 🔒 STABLE |
| `package.json` | Dependencias y scripts 🔒 STABLE |
| `index.html` | Entry point HTML 🔒 STABLE |
