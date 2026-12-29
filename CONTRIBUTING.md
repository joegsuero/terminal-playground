# Contributing to Terminal Playground

Thanks for taking the time to contribute. This document covers the workflow,
the layout of the codebase, and the conventions the project follows.

## Getting set up

```bash
git clone https://github.com/joegsuero/terminal-playground.git
cd terminal-playground
yarn install
yarn dev          # http://localhost:8080
```

The project uses **Yarn v1**. Please commit `yarn.lock` changes when you add or
update a dependency, and do not add a `package-lock.json`.

### Everyday commands

| Command | What it does |
|:---|:---|
| `yarn dev` | Dev server with hot reload |
| `yarn test` | Vitest in watch mode |
| `yarn test:run` | Vitest once (what `yarn deploy` gates on) |
| `yarn lint` | ESLint over the whole repo |
| `yarn build` | Production build into `dist/` |
| `yarn preview` | Serve the production build locally |

## How the codebase is organised

```
src/
├── lib/          Framework-agnostic engine. No React in here.
│   ├── syntax.ts         The bash grammar: source text to a tree
│   ├── interpreter.ts    Runs the tree: expansions, pipes, control flow, scripts
│   ├── builtins.ts       Commands that change the shell itself: export, read, test...
│   ├── ShellSession.ts   Linux session: cwd, variables, aliases, history
│   ├── DockerSession.ts  Docker session: a ShellSession with the docker command
│   ├── ContainerSession.ts  A shell inside a container
│   ├── DockerEngine.ts   Simulated daemon state: containers, images, volumes, networks
│   ├── vfs.ts            The virtual file system
│   ├── ReadlineShell.ts  Line editing, history, completion, Ctrl+C, live output
│   └── repl.ts           The ReplSession contract shared by both backends
├── commands/
│   ├── linux/    One module per Linux command
│   └── docker/   The docker CLI, the images and what runs in containers
├── components/   React UI (workbench, xterm.js terminal, tmux panes, guide)
├── data/         Lesson content
├── hooks/        React hooks (lesson runner, achievements, challenges)
└── store/        Zustand store (progress, stats, streak)
```

The single most important rule: **`src/lib/` and `src/commands/` must not import
React or any browser-only API.** The engine is deliberately framework-agnostic
so it can run in tests, in a worker, and eventually as a standalone package.
Anything that needs the DOM belongs in `src/components/`.

How the pieces fit together, and why Docker is simulated rather than real, is
explained in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Adding a command

Every command is a module exporting an object that satisfies the `Command`
interface from `src/types/types.ts`:

```ts
import { Command } from "@/types/types";
import { err, lines } from "./util";

export const myCommand: Command = {
  name: "mycmd",
  description: "One line, shown by help",
  execute: (args, fs, history, stdin) => {
    // Return TerminalLine[]; `err` lines go to stderr.
    return args.length > 0 ? lines(args) : [err("mycmd: missing operand")];
  },
};
```

Then register it in `src/commands/linux/index.ts`. Docker subcommands follow
the same idea with an `(args, engine, client)` signature; see `src/commands/docker/`.

A command that keeps printing until Ctrl+C (like `ping` or `tail -f`) also
implements `follow`, which returns a `CommandStream`. See
[Live output](docs/ARCHITECTURE.md#live-output). One that runs other commands or
asks questions implements `run`; `xargs.ts` is a short example.

Guidelines:

- **Read and write through the `fs` facade** (`resolvePath`, `getFile`,
  `createFile`, ...). Never touch `VirtualFileSystem` directly from a command.
- **Return `type: "error"` for error output.** The pipeline engine relies on that
  to route stderr, set the exit status, and make `2>` / `&>` / `2>&1` work.
- **Consume `stdin`** when the command can sensibly appear on the right-hand side
  of a pipe.
- **Match real output formats** where it is cheap to do so. People compare what
  they see here against a real shell. `src/lib/__fixtures__/bash-cases.json` is
  the place for behaviour you have checked in a real bash.

## Tests

The engine is an interpreter, so it breaks silently without tests. Anything that
touches `src/lib/` or `src/commands/` needs test coverage.

Tests live next to the code as `*.test.ts` and run in Node (no DOM):

```ts
import { describe, it, expect } from "vitest";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem } from "./vfs";

it("does the thing", () => {
  const sh = new ShellSession(new VirtualFileSystem());
  expect(sh.execute("echo hi").lines[0].content).toBe("hi");
});
```

Two conventions worth following:

- **Test observable behaviour, not internals** — run a command line and assert on
  the output or on the resulting file system state.
- **Every bug fix gets a regression test.** The suite in `ShellSession.test.ts`
  opens with the cases from issue #1 for exactly this reason.

## Pull requests

1. Open an issue first for anything larger than a bug fix, so the approach can be
   agreed before you write code.
2. Branch off `main`.
3. Make sure `yarn lint`, `yarn test:run` and `yarn build` all pass. There is no
   CI to catch it for you, and `yarn deploy` runs the same three as a gate.
4. Describe what changed and why. Screenshots or a short recording help a lot for
   UI changes.

### Style

- TypeScript, no `any` unless there is genuinely no alternative.
- Match the surrounding code: it favours small pure functions, explicit names and
  comments that explain *why* rather than *what*.
- **Write user-facing strings in English.** Lessons, achievements, challenges and
  command output are all English.

## Analytics

The site reports page views through Cloudflare Web Analytics, which is
cookie-free and needs no consent banner. The beacon is injected from
`src/components/Analytics/CloudflareAnalytics.tsx`, and only when
`VITE_CF_BEACON_TOKEN` is set -- copy `.env.example` to `.env.local` to opt in
locally. **Dev runs, tests and forks send nothing by default.**

Note the ceiling: Cloudflare Web Analytics has no custom events, so the
learning funnel (first command, lesson started, lesson completed) is not
measured. Adding it means moving to an events-capable provider such as Umami or
Plausible; `src/lib/analytics.ts` is the file to change.

## Deployment

Deploying is manual and deliberate: there is no CI. From an up-to-date `main`:

```bash
yarn deploy
```

The analytics token is a build-time variable, so `.env.local` must be present
when you build or the deployed site reports nothing.

`predeploy` runs `lint`, `test:run` and `build` in that order, so a lint error or
a failing test stops the deploy before anything is published. Only if all three
pass does `gh-pages` push `dist/` to the `gh-pages` branch, which is what GitHub
Pages serves.

It adds files and removes none (`--add`). Browsers and GitHub Pages keep the old
`index.html` for some minutes after a deploy, and that page still asks for the
files of its own version: without them, a tab that opens then would not load.

Because nothing deploys automatically, **the site is only as current as the last
person who ran that command.** If you merge a user-visible fix, deploy it.

### The npm package

`package/` is published by hand too, and only by whoever owns the name on npm. Set
the version in `package/package.json`, then:

```bash
cd package
npm publish   # runs lint, the tests and yarn build:package first
```

## License

By contributing you agree that your contributions are licensed under the
[MIT License](LICENSE).
