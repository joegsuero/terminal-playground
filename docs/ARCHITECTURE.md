# Architecture

Terminal Playground is a static single-page app. There is no backend: every
shell, file system and Docker daemon is simulated in the browser, and state is
kept in `localStorage`. The database of the SQL tab is a real PostgreSQL, kept in
IndexedDB. This document explains how the pieces fit together.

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
  (`dockerHost.ts`), with one more command: `docker`.
- **`ContainerSession`** is a `ShellSession` inside a container: its own files,
  processes and users, and only the programs its image has. `docker run -it` and
  `docker exec -it` pause with `{ attach: session }`, the lines typed go to that
  session, and the command goes on when it is left.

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
(`read`, `cat` alone) or takes the whole pane (`vim`, `less`, `top`), it yields a `Pause` (`process.ts`);
the session returns to `ReadlineShell`, which resumes it later. Ctrl+C throws
`Interrupt` into the generator.

A program that ends a pipe normally gets its input whole. The ones in `filters.ts`
(`grep`, `sed`, `awk`, `tee`…) take it line by line, so `docker logs -f web | grep GET`
shows each line as it comes. `su`, `sudo -i` and `bash` open a shell inside the one they
were typed in (`ShellSession.openShell`), as `ssh` and `docker exec -it` do.

Output is text, line breaks included: files end with a line break as on a real
system, so `wc -l`, `>>` and `diff` need no special cases.

`__fixtures__/bash-cases.json` holds scripts with the output and status a real
bash gave them, and `interpreter.test.ts` holds the sandbox to them.

## Full-screen programs

A program that wants the whole pane yields a `frame` (`src/lib/screen/frame.ts`):
the rows to show and where the cursor goes. `ReadlineShell` switches to the
terminal's other screen, writes the rows that changed and sends the next key
back. The programs never touch xterm: `vim.ts` and `nano.ts` are classes with
`key(k)` and `frame(rows, columns)`, so their tests type keys and read the text.
`fixtures/vim.json` and `fixtures/nano.json` hold what the real editors did with
the same keys.

Ctrl+Z puts the generator that was running in the list of jobs, and `fg` goes on
from where it was waiting.

## Processes and jobs

`machine.ts` keeps the process table, one per file system, so panes see each
other's processes. `cmd &` runs in a copy of the session (`fork()`), and
`jobs.ts` moves it forward with timers while the prompt is free; its output
reaches the pane through `onOutput`.

`services.ts` describes what `systemctl` starts and what each service writes to the
log; `cron.ts` runs the jobs of `crontab` at each minute while the page is open.
`liveFiles.ts` answers for `/proc` and `/dev`, whose contents are worked out when
someone reads them. `packages.ts` knows which programs each `apt` package brings.

## Users and permissions

`access.ts` decides from a file's owner, group and mode whether the session's
`user` may read, write or enter it. The facade methods that change files return
`false` when they may not, with the system's message in `session.problem`;
`whyMissing(path)` explains why `getFile` found nothing. Users and groups live in
`/etc/passwd` and `/etc/group` in the virtual file system. `sudoers.ts` reads
`/etc/sudoers`. `passwords.ts` keeps what was typed in memory only: `/etc/shadow`
gets random characters, and after a reload any password is accepted.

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

Its page in `manual.ts` is what `man`, `--help` and the completion of options read.
A test requires one for every command, and that the programs in `/usr/bin` are the
ones that exist. `__fixtures__/*.json` hold what the real tools printed for the same
lines, files and statuses included, and `golden.test.ts` replays them.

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

- `catalog.ts` describes the images: size, entrypoint, command, ports, version.
  `rootfs.ts` turns that into files, and `packages.ts` has what `apt-get` and
  `apk` can add. Programs are files too, so an image without `curl` has no `curl`.
- `runtime.ts` runs the main process of each container: a generator like any
  command, moved along by a timer, that writes to the container's log. The
  container is running for as long as it is. `programs.ts`, `nginx.ts` and
  `apps.ts` hold the servers and languages, and the databases have a small engine
  each. An image known only by name is a stand-in, and says so in its log.
- There is no JavaScript or Python engine in a container. `appSource.ts` reads
  simple programs and works out what they print, where they listen and what they
  answer, so changing `server.js` changes what the app says.
- `build.ts` runs a Dockerfile (`dockerfile.ts` reads it) on a copy of the base
  image's files. An image is its base from the catalog plus what changed.
- `files.ts` joins the files a container sees: its image's, its own changes and
  its mounts (`lib/mounts.ts`). A volume is a directory of the host, under
  `/var/lib/docker/volumes`. Only what a container changed is saved
  (`lib/fsChanges.ts`).
- `net.ts` decides who reaches whom. A server program registers a function on
  its port (`Machine.servers`); `curl`, `wget`, `ping` and `proxy_pass` ask the
  session they run in, and it looks among the published ports, the containers on
  the same networks and, last, the small internet of `lib/web.ts`.
- `template.ts` is the part of Go templates that `--format` uses, for `inspect` and
  the lists alike.
- `composeFile.ts` reads a `compose.yaml` (with `lib/yaml.ts`) and turns each
  service into the options of `docker create`. `compose.ts` makes what is missing or
  different with the same functions as the other commands, and finds its containers
  again by their labels.
- `cli.ts` is the `docker` command itself. Handlers take `(args, engine, client)`,
  where `client` is the shell it was typed in, and return `{ out, err, note }`, or
  are generators when they take their time. Daemon
  errors are thrown as `DockerError` and use the real messages: name conflicts,
  busy ports, images in use, *pull access denied*.
- `note` is a dimmed aside from the simulator, kept apart from program output,
  for the places where it has to differ from real Docker.

## Git

`git` is one more command of the shell (`src/commands/git/`), so it works in every
session on the same virtual files. The engine is in `src/lib/git/`: objects, index,
refs and logs live in `.git` as in the real one, with the same SHA-1 ids, and
objects are kept uncompressed because the browser's storage is text. `xdiff.ts`,
`merge3.ts` and `graph.ts` follow git's own algorithms so that hunks, conflicts and
graphs come out equal; `__fixtures__/git-cases.json` holds what git 2.43 answered.

git is more than a third of the code of the shell, so `lazy.ts` downloads it the first
time someone types it, and the Git tab before it opens. The tests load it beforehand
(`src/test/setup.ts`), because they look at the output at once.

There is no network. `https://github.com/OWNER/REPO` is a bare repository in
`/srv/git/github.com/OWNER/REPO.git`; `hosted.ts` writes the ready-made ones the
first time someone asks for them. `GitTerminal` is a plain `ShellSession` on a
clean home, with the branch in its prompt.

## Kubernetes

`src/lib/k8s/` is a cluster of one node, as `kind` makes it, and
`src/commands/kubernetes/` is `kubectl`. `KubernetesSession` is a `DockerSession`
with one more command, so images built with `docker build` can run in the cluster.

- `Cluster.ts` is the store of objects and the clock. Objects are never changed in
  place: `save` puts a new one with a new `resourceVersion`, and `since(version)` is
  what `get -w` reads. After a change, `settle()` runs the controllers round after round
  until none has anything left to do; what has to happen later asks for it with
  `wakeAt(time)`. A new cluster is made by running its first day at full speed.
- `api.ts` is the API server: defaults, validation (`schema.ts` reads the fields of
  each kind from `schemaText.ts`, which `kubectl explain` shows too), admission (quotas,
  limits, addresses) and deletion. Its errors are `ApiError`, in the server's words.
- `controllers/` has one file for each: deployments, jobs, endpoints, the scheduler...
- `kubelet/` takes each pod through its life. `NodeEngine` is a `DockerEngine` of its own
  for the node, so containers are the ones of the Docker simulator, with their files,
  programs and logs.
- `network.ts` resolves the names of the cluster and finds the program behind an address;
  the containers get it through `DockerEngine.network`. `ingress.ts` is ingress-nginx.
  Ports 80, 443 and 30080 of the computer lead to the node, as `~/kind.yaml` says.
- `rbac.ts` answers `auth can-i` and `--as`. Whoever uses the playground is the
  administrator.
- A kind or an option that is not simulated says so in a note and does nothing; fields
  that are kept but have no effect are listed in `idle.ts`.

## SQL

The database is not simulated: it is PostgreSQL compiled to WebAssembly (PGlite). What
is ours is the way to it, on a computer like the one of the Linux tab.

- `src/lib/pg/server.ts` is the server. PostgreSQL here is one process with one
  connection to one database, and `PgServer` gives each pane a session of its own: when
  its turn comes, its user, settings and database are put back. While one has a
  transaction open, the others wait, and are told so. If the process dies it starts
  again on the same files.
- `protocol.ts` writes and reads the messages of PostgreSQL, `pglite.ts` starts the
  process, and `shop.ts` is the database people learn on: always the same rows.
- `src/lib/psql/` is `psql`: `scan.ts` finds where a statement ends, `print.ts` draws the
  tables, `describe.ts` is `\d` and its family, and `repl.ts` is psql at the keyboard, which
  the shell attaches to the pane as it does with a container. `__fixtures__/psql-cases.json`
  holds what psql 16 printed for 137 scripts. Where PostgreSQL 19, the one of PGlite, answers
  something else, the case says why.
- `src/commands/sql/` has the programs: `psql`, `createdb`, `dropdb` and `pg_dump`.
- In the page, `components/Terminal/postgres.ts` downloads PostgreSQL when the tab opens and runs it
  in a worker, so no other tab waits for it. A query cannot be stopped half way:
  the second Ctrl+C ends the worker, and the server starts again on what it last kept.
- `databases.ts` keeps the files of the server, compressed, in IndexedDB. The server saves them
  whole, a moment after the last change, so two tabs of the browser cannot mix theirs: the last
  one to save wins. Starting over makes the stores of before *stale*: they save nothing more.

## Lessons and progress

Lessons are data (`src/data/*Lessons.ts`). The guide never types for the user:
`useLessonRunner` watches every command that runs and compares it with the
current step through `lessonCheck.commandMatches`, which parses both lines, so
quoting and spacing do not matter. In the SQL tab `sqlMatches` compares statements as
PostgreSQL reads them: case, spaces and line breaks do not matter either, and the final
semicolon does. The lesson suites are executed end to end in
tests, so a step the simulator cannot run fails the build.

Progress, streaks, achievements and the daily challenge live in a Zustand store
persisted under `terminal-storage`. The Linux file system persists under
`linux-vfs-v1`, the one of the Git terminal under `git-vfs-v1`, the Docker daemon
under `docker-engine-v2`, the cluster under `k8s-cluster-v1` and
the files of the SQL terminal under `sql-vfs-v1`, with its databases in IndexedDB.

## Environments

`src/lib/environments.ts` is the single registry of environments (Linux,
Docker, Git, Kubernetes and SQL), each with its accent colour.
Adding a CLI means one entry there, a session implementing `ReplSession`, a
terminal component and its lessons.

## In other pages

`embed.html` is a second page of the build, for iframes ([EMBED.md](EMBED.md) is for
those who use it). It has no React: `src/embed/terminal.ts` puts one xterm and one
`ReadlineShell` in an element, with its own styles.

- `url.ts` reads what the address asks for. Anyone can write one, so names are checked
  against lists and everything else is text for the simulator.
- `environments.ts` makes the computer, a new one every time. It never uses the saved
  state of the playground, which lives at the same origin.
- `files.ts` puts the author's files in the folder the terminal opens in.

The npm package (`package/`) is the same terminal as a web component,
`src/embed/package.ts`, built by `vite.package.config.ts`. `package/index.d.ts` is its
public side, written by hand; the code is checked against it. It leaves out SQL, whose
database is 16 MB of files that each bundler wants served in its own way.
`commands.ts` turns the functions of `defineCommand` into commands of the shell: each one
is a file in `/usr/local/bin` and an entry in `Machine.programs`.

## Deployment

`yarn deploy` runs lint, the test suite and the production build, then pushes
`dist/` to the `gh-pages` branch, which GitHub Pages serves. `404.html` is a copy
of `index.html`, so deep links load the app. The files of the versions before stay
there, because a page from before the deploy still asks for them. If one does not
arrive anyway, `TerminalBoundary` says so in place of the terminal.
