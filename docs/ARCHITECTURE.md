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
│  ShellSession ─ parser → interpreter → commands/linux/* ─┐                 │
│                                                          ├─ virtual files  │
│  DockerSession ─ commands/docker/* ─ DockerEngine       (panes share both) │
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

- **`ShellSession`** owns a cwd, variables, aliases, functions and history. It
  hands each line to the shell language described below.
- **`DockerSession`** is a `ShellSession` on the computer Docker runs on
  (`dockerHost.ts`), with one more command: `docker`. After `docker run -it` /
  `docker exec -it` it attaches to a small shell inside the container until
  `exit` or Ctrl+D.

Every pane gets its own session, but all Linux panes share one
`VirtualFileSystem` and all Docker panes share one `DockerEngine`. Writing a
file in one pane is visible in the next, as on a real machine.

## The shell language

A line, or a whole script, goes through three steps:

1. **`syntax.ts`** parses it into a tree: words, redirections, here-documents,
   pipelines, `if` / `for` / `while` / `case`, functions, `[[ ]]` and `(( ))`.
   `Incomplete` means the user has more to type, and the prompt becomes `> `.
2. **`interpreter.ts`** runs the tree: expansions (`$VAR`, `${x%.*}`, `$(…)`,
   globs), subshells, exit statuses. `arith.ts`, `condition.ts` and `glob.ts` do
   the arithmetic, the tests and the patterns.
3. A name resolves to a function, a **builtin** (`builtins.ts`: what has to
   change the shell itself, like `export` or `read`), a module in
   `commands/linux`, or a script in the virtual file system.

Everything that runs is a generator. When it has to wait (`sleep`), needs a line
(`read`, `cat` alone) or opens an editor, it yields a `Pause` (`process.ts`);
the session returns to `ReadlineShell`, which resumes it later. Ctrl+C throws
`Interrupt` into the generator.

Output is text, line breaks included: files end with a line break as on a real
system, so `wc -l`, `>>` and `diff` need no special cases.

`__fixtures__/bash-cases.json` holds scripts with the output and status a real
bash gave them, and `interpreter.test.ts` holds the sandbox to them.

## Processes and jobs

`machine.ts` keeps the process table, one per file system, so panes see each
other's processes. `cmd &` runs in a copy of the session (`fork()`), and
`jobs.ts` moves it forward with timers while the prompt is free; its output
reaches the pane through `onOutput`.

## Users and permissions

`access.ts` decides from a file's owner, group and mode whether the session's
`user` may read, write or enter it. The facade methods that change files return
`false` when they may not, with the system's message in `session.problem`;
`whyMissing(path)` explains why `getFile` found nothing. Users and groups live in
`/etc/passwd` and `/etc/group` in the virtual file system.

## Commands

A Linux command is a module exporting a `Command` (`src/types/types.ts`):

```ts
execute(args, fs, history, stdin): TerminalLine[]
follow?(args, fs): { lines, stream } | null   // optional: live output
run?(args, session, io): Running<number>      // optional: runs commands, asks, waits
```

`fs` is the session's file-system facade (`resolvePath`, `getFile`,
`createFile`, …). Lines with `type: "error"` are stderr. The exit status is 1
after an error and 0 otherwise; a command with other statuses sets `fs.status`
(`grep` finding nothing is 1 without an error).

### Live output

`ping` and `tail -f` keep printing until they finish or the user presses Ctrl+C.
A command opts in with `follow`, which returns its first lines and a
`CommandStream { delay, tick(), interrupt() }`. It is used when the command writes
straight to the screen: no pipe, no redirect, not inside `$(…)`. Otherwise
`execute` runs and the command ends at once. `ReadlineShell` drives the stream with timers, ignores
input except Ctrl+C, and cancels it when the pane closes.

## The Docker simulator

Real Docker cannot run in a browser and a hosted daemon would need a backend,
so the CLI is simulated (`src/commands/docker/`). A fresh daemon starts empty,
like a new install, with the `bridge`, `host` and `none` networks.

- `catalog.ts` decides how an image behaves: a **service** keeps running (nginx,
  postgres), a **task** exits (hello-world), a **shell** image exits unless it
  gets a terminal (ubuntu, alpine).
- `cli.ts` is the `docker` command itself. Handlers take `(args, engine, client)`,
  where `client` is the shell it was typed in, and return `{ out, err, note, attach }`. Daemon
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
