<div align="center">

# Terminal Playground

**Learn the command line in your browser. Break things; nothing happens.**

Linux, Docker, Git and Kubernetes terminals, simulated, and a real PostgreSQL to practise SQL, with
guided lessons that check what you actually type. No install, no account, no server.

[**Try it live →**](https://joegsuero.github.io/terminal-playground/)

[![Live demo](https://img.shields.io/badge/demo-live-3ddc84?style=flat-square)](https://joegsuero.github.io/terminal-playground/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.app.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-9b87ff?style=flat-square)](CONTRIBUTING.md)

![Two terminal panes: tail -f follows a log file while the other pane appends to it and pings github.com](docs/images/workbench.png)

</div>

## Why

The hardest part of learning the terminal is often everything around it:
installing a Linux VM or Docker, worrying that `rm -rf` will cost you a
weekend, and tutorials that let you copy commands without understanding them.

Terminal Playground removes all of that. Open a tab and you have a shell. It
behaves like the real thing — pipes, redirects, globs, `tail -f`, `Ctrl+C` —
but every file, process and container is simulated in your browser. Only the
database is not simulated: it is PostgreSQL itself, compiled to WebAssembly.

## Features

- **A real-feeling shell.** Over 200 commands (`ls`, `grep`, `sed`, `awk`,
  `find`, `tar`, `jq`, `rsync`, `dig`, `ps`, …), each with its `man` page, and
  pipes, `&&` / `||` / `;`,
  redirects including `2>&1`, globs, brace expansion, `$(…)`, aliases,
  environment variables and history expansion (`!!`).
- **Scripts.** Variables, `if`, `for`, `while`, `case`, functions, arrays,
  `read` and here-documents, at the prompt or in a `script.sh` you write in
  `nano` and run with `./script.sh`.
- **Users and permissions.** Files have owners and modes that are enforced, so
  `Permission denied` is real, and `sudo`, `chown`, `umask` and `adduser` fix it.
  `/etc/sudoers` decides who may do what. Passwords you type are never saved.
- **A server to look after.** Services with `systemctl` and `journalctl`,
  packages with `apt`, scheduled jobs with `crontab`, logs that grow in
  `/var/log`, and a `/proc` and `/dev` to look into.
- **Programs that take the whole screen.** `vim` with its modes, motions,
  macros and `:s`; `nano`, `less`, `top`, `htop` and `watch`. `Ctrl+Z` suspends
  any of them and `fg` brings it back.
- **Live output.** `ping` replies once a second and `tail -f` follows a file
  until you press `Ctrl+C`. Split the screen and watch one pane react to the
  other.
- **A Docker daemon you can't break.** `run`, `exec -it` into a container,
  `ps`, `logs`, `inspect`, `build`, volumes, networks, `commit`, `save` /
  `load`, `system prune`… The error messages are the real ones: name
  conflicts, busy ports, images in use. The computer it runs on has the whole
  shell too, so `docker ps -q | wc -l` and `nano Dockerfile` just work.
- **Containers that are really separate.** Each one has its own files, processes
  and programs, lives as long as its command, and forgets everything when it is
  removed, unless you gave it a volume.
- **Images built from your Dockerfile.** `docker build` runs its steps, with the
  cache, stages and `.dockerignore`, and points at the line that fails.
- **Servers that answer.** `postgres`, `mysql`, `redis`, `mongo`, `nginx`,
  `httpd`, `caddy`, `rabbitmq` and `wordpress` keep their data and speak through
  their own clients (`psql`, `mongosh`, `redis-cli`…).
- **Networks that connect.** `curl localhost:8080` gets the page the container
  serves, containers find each other by name on their own network, and nginx can
  stand in front of your app.
- **Git on the same files.** Commits, branches, merges with conflicts, `stash`,
  `rebase -i`, `bisect`, and remotes to clone, pull and push. Commit ids are the
  ones the real Git would give, and its output is held to 126 recorded scenarios.
- **A Kubernetes cluster.** `kubectl` with deployments, services, probes, config maps,
  jobs, volumes, autoscaling, Ingress and roles. Pods are scheduled, pulled, restarted
  and rolled out while you watch, with the events and errors of the real one.
- **A real PostgreSQL.** The SQL tab runs PostgreSQL in your browser, by way of
  [PGlite](https://pglite.dev), so every query, plan and error is the real one. You talk to it
  with a `psql` held to 137 recorded scripts: `\d`, `\copy`, `\x`, variables, Tab completion. The database
  is a small shop with 300 orders. It is a download of a few megabytes, only when you open that tab.
- **Break it, then start over.** Your work is saved in your browser, and one
  button puts an environment back to how it was.
- **Lessons that check your work.** 71 guided lessons (10 Linux, 13 Docker,
  14 Git, 17 Kubernetes, 17 SQL).
  The guide never types for you: it watches the commands you run and moves on
  when you get the step right.
- **tmux built in.** Split panes and open windows with `Ctrl+B`, like the real
  multiplexer.
- **Progress that sticks.** Daily challenges, streaks and achievements, all
  saved in your browser.
- **Works on your phone.** An extra key row (Tab, Ctrl, arrows, `|`, `~`, Paste)
  appears on touch screens and stays above the keyboard, with the command of the
  lesson in sight.

<table>
  <tr>
    <td><img src="docs/images/lesson.png" alt="The guide open next to the terminal, on step 4 of the Navigation Basics lesson" /></td>
    <td><img src="docs/images/docker.png" alt="The Docker environment: nginx running, then a shell inside an Ubuntu container" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Guided lessons check the command you ran</sub></td>
    <td align="center"><sub>Run containers, then step inside one</sub></td>
  </tr>
</table>

## Keyboard shortcuts

| Keys | Action |
|:---|:---|
| `Alt` `G` | Show or hide the guide |
| `Tab` | Complete a command, an option, a file or a container |
| `→` | Take the suggestion in grey, from your history |
| `↑` `↓` · `Ctrl` `R` | Walk or search the history |
| `Alt` `.` | Last word of the command before |
| `Ctrl` `A` / `E` / `U` / `K` / `W` / `Y` / `_` | Edit the line as in bash |
| `Ctrl` `C` | Stop a running command, or copy the selected text |
| `Ctrl` `V` | Paste |
| `Ctrl` `Z` | Suspend the command; `fg` brings it back |
| `Ctrl` `D` | Leave a container shell |
| `Ctrl` `B` then `%` / `"` | Split the pane side by side / top and bottom |
| `Ctrl` `B` then arrows / `z` / `x` | Move between panes / zoom / close |
| `Ctrl` `B` then `c` / `n` | New window / next window |
| `Ctrl` `B` then `?` | Every shortcut |

## In your own page

Put a terminal in your documentation with one line, and choose its files and
its first command:

```html
<iframe src="https://joegsuero.github.io/terminal-playground/embed?env=git&run=git+init" title="Git terminal" width="100%" height="420" loading="lazy" style="border:0"></iframe>
```

[docs/EMBED.md](docs/EMBED.md) has everything the address can say. To serve it from
your own site, or to add commands of your own (your CLI, for example), use the web
component in [package/](package/README.md).

## Running it locally

You need [Node.js](https://nodejs.org/) 20 or newer and
[Yarn](https://classic.yarnpkg.com/) 1.x.

```bash
git clone https://github.com/joegsuero/terminal-playground.git
cd terminal-playground
yarn install
yarn dev          # http://localhost:8080/terminal-playground/
```

| Command | What it does |
|:---|:---|
| `yarn dev` | Development server with hot reload |
| `yarn test` | Test suite in watch mode (`yarn test:run` runs it once) |
| `yarn lint` | ESLint |
| `yarn build` | Production build into `dist/` |
| `yarn build:package` | The npm package into `package/dist/` |
| `yarn deploy` | Lint, test and build, then publish to GitHub Pages |

## How it works

Everything runs client-side. The shell is a small interpreter written in
TypeScript: a parser for bash syntax, a virtual file system shared by every
pane, and one module per command. The Docker CLI is a simulation backed by an
in-memory daemon. The engine has no React in it, so the whole of it is covered
by tests that run in Node, including every lesson, executed step by step. The
exception is the SQL tab, where PostgreSQL runs in a web worker.

```
src/
├── lib/          The engine: parser, sessions, virtual file system, Docker daemon
├── commands/     One module per Linux command; the docker CLI
├── components/   React UI: workbench, xterm.js terminal with tmux panes, guide
├── data/         Lesson content
└── store/        Progress, streaks and achievements (Zustand, saved locally)
```

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the details, including
how commands stream output and why Docker is simulated rather than real.

**Built with** React 18, TypeScript, Vite, [xterm.js](https://xtermjs.org/),
Zustand, Tailwind CSS, Radix UI and Vitest.

## Roadmap

- [x] Linux shell with pipes, redirects and live output
- [x] Docker CLI with containers, images, volumes, networks and Compose
- [x] Lessons that validate the commands you run
- [x] **Git** environment: commits, branches, merges and conflicts
- [x] **Kubernetes** environment: pods, deployments and services with `kubectl`
- [x] **SQL** environment: a real PostgreSQL with `psql`
- [ ] Lessons checked against the resulting state, so any valid solution counts
- [x] Live output for `docker logs -f` and `docker stats`

Ideas are welcome: [open an issue](https://github.com/joegsuero/terminal-playground/issues/new/choose).

## Contributing

Contributions of every size are welcome, from a missing flag in `ls` to a whole
new environment. [CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, how to add
a command, and the conventions the code follows.

If a command prints something different from a real terminal, please
[report it](https://github.com/joegsuero/terminal-playground/issues/new?template=command.yml):
matching real output is the whole point.

## Privacy

No accounts and no cookies. Your files, databases, progress and history stay in
your browser's storage. The public site counts page views with
[Cloudflare Web Analytics](https://www.cloudflare.com/web-analytics/), which is
cookie-free and does not track individuals. The page for iframes counts nothing.

## License

[MIT](LICENSE) © [José Daniel García Suero](https://github.com/joegsuero)
