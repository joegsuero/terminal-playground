# Architecture

Terminal Playground is a static single-page app. There is no backend: every
shell, file system and Docker daemon is simulated in the browser, and state is
kept in `localStorage`. This document explains how the pieces fit together.

```
┌──────────────────────────── React (src/components, src/pages) ─────────────┐
│  Workbench: top bar · environment tabs · guide (lessons, daily, progress)  │
│                                                                            │
│  TmuxTerminal ── one xterm.js per pane, tmux-style splits and windows      │
│      │                                                                     │
│      ▼                                                                     │
│  ReadlineShell ── line editing, history, completion, Ctrl+C, streaming     │
└──────┼─────────────────────────────────────────────────────────────────────┘
       │ ReplSession (src/lib/repl.ts)
       ▼
┌──────────────────────────── Engine (src/lib, src/commands) — no React ─────┐
│  ShellSession ─ parser → pipelines → commands/linux/*  ─┐                  │
│                                                         ├─ VirtualFileSystem│
│  DockerSession ─ commands/docker/* ─ DockerEngine        │  (shared by panes)│
└────────────────────────────────────────────────────────────────────────────┘
```

## The rule that shapes everything

`src/lib/` and `src/commands/` never import React or browser-only APIs. The
engine is plain TypeScript, so it runs under Vitest in Node, and the UI is a thin
layer on top. Anything that needs the DOM lives in `src/components/`.

## Sessions

Both environments implement `ReplSession` (`src/lib/repl.ts`): `execute(line)`,
`prompt()`, `welcome()`, `complete()` and `getStatus()`. The terminal UI knows
nothing else about them, which is what makes adding an environment cheap.

- **`ShellSession`** owns a cwd, environment variables, aliases and history. It
  tokenises and parses the line (`src/lib/shell.ts`: quoting, escapes, globs,
  braces, `$VAR`, `$(…)`, `!!`, pipes, `&&` / `||` / `;`, redirects including
  `2>`, `&>` and `2>&1`) and runs each pipeline stage through a command module.
- **`DockerSession`** runs the simulated `docker` CLI on a host prompt, and after
  `docker run -it` / `docker exec -it` attaches to a small shell inside the
  container until `exit` or Ctrl+D.

Every pane gets its own session, but all Linux panes share one
`VirtualFileSystem` and all Docker panes share one `DockerEngine`. Writing a
file in one pane is visible in the next, as on a real machine.

## Commands

A Linux command is a module exporting a `Command` (`src/types/types.ts`):

```ts
execute(args, fs, history, stdin): TerminalLine[]
follow?(args, fs): { lines, stream } | null   // optional: live output
```

`fs` is the session's file-system facade (`resolvePath`, `getFile`,
`createFile`, …). Lines with `type: "error"` are stderr: the pipeline engine
routes them for `2>` and `2>&1` and sets the exit status from them.

### Live output

`ping` and `tail -f` keep printing until they finish or the user presses Ctrl+C.
A command opts in with `follow`, which returns its first lines and a
`CommandStream { delay, tick(), interrupt() }`. The session only uses it when the
command runs alone and straight to the screen: no pipe, no redirect, not inside
`$(…)`, nothing after it on the line. Otherwise `execute` runs and the command
terminates as before. `ReadlineShell` drives the stream with timers, ignores
input except Ctrl+C, and cancels it when the pane closes.

## The Docker simulator

Real Docker cannot run in a browser and a hosted daemon would need a backend,
so the CLI is simulated (`src/commands/docker/`). A fresh daemon starts empty,
like a new install, with the `bridge`, `host` and `none` networks.

- `catalog.ts` decides how an image behaves: a **service** keeps running (nginx,
  postgres), a **task** exits (hello-world), a **shell** image exits unless it
  gets a terminal (ubuntu, alpine).
- Handlers take `(args, engine)` and return `{ out, err, note, attach }`. Daemon
  errors are thrown as `DockerError` and use the real messages: name conflicts,
  busy ports, images in use, *pull access denied*.
- `note` is a dimmed aside from the simulator, kept apart from program output,
  for the places where it has to differ from real Docker.

## Lessons and progress

Lessons are data (`src/data/*Lessons.ts`). The guide never types for the user:
`useLessonRunner` watches every command that runs and compares it with the
current step through `lessonCheck.commandMatches`, which parses both lines, so
quoting and spacing do not matter. Both lesson suites are executed end to end in
tests, so a step the simulator cannot run fails the build.

Progress, streaks, achievements and the daily challenge live in a Zustand store
persisted under `terminal-storage`. The Linux file system persists under
`linux-vfs-v1` and the Docker daemon under `docker-engine-v2`.

## Environments

`src/lib/environments.ts` is the single registry of environments (Linux,
Docker, and Git and Kubernetes marked *soon*), each with its accent colour.
Adding a CLI means one entry there, a session implementing `ReplSession`, a
terminal component and its lessons.

## Deployment

`yarn deploy` runs lint, the test suite and the production build, then pushes
`dist/` to the `gh-pages` branch, which GitHub Pages serves. `404.html` is a copy
of `index.html`, so deep links load the app.
