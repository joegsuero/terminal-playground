# @terminal-playground/core

A Linux, Docker, Git or Kubernetes terminal for your own page, as one HTML tag.
Everything is simulated in the browser: there is no backend, and nothing a
visitor types can break anything. It is the engine of
[Terminal Playground](https://joegsuero.github.io/terminal-playground/).

```bash
npm install @terminal-playground/core
```

```html
<script type="module">
  import "@terminal-playground/core";
</script>

<terminal-playground env="git" run="git init"></terminal-playground>
```

Without a bundler, import it from a CDN:

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/@terminal-playground/core@0.1.0/dist/index.js"></script>
```

If you only want a terminal in a page, [an iframe](https://github.com/joegsuero/terminal-playground/blob/main/docs/EMBED.md)
is shorter and has the SQL terminal too. This package is for serving it from your
own site and for adding commands of your own.

## The tag

| Attribute | What it does | If it is left out |
|:---|:---|:---|
| `env` | `linux`, `docker`, `git` or `kubernetes` | `linux` |
| `run` | What to run when it opens, one command on each line | Only the prompt |
| `files` | The files it starts with, in JSON: `{"notes.txt": "hello\n"}` | The ones of the playground |
| `theme` | `dark`, `light`, or `auto` to follow the visitor's system | `dark` |

They are properties of the element too, where `files` is an object, and
`restart()` begins again. It is 420 pixels high: change it with CSS.

```css
terminal-playground { height: 300px; border-radius: 8px; overflow: hidden; }
```

- Files go in the folder the terminal opens in, which then has those and nothing
  else. `src/main.js` makes the folder too, and one that begins with `#!` can
  be run.
- Each terminal is a new computer. Nothing is saved, and two on a page do not
  see each other.
- It does not take the keyboard by itself: a click goes in, or
  <kbd>Tab</kbd> and <kbd>Enter</kbd>, and <kbd>Shift</kbd> <kbd>Tab</kbd> comes out.
- Your page's styles do not reach it, and its own do not reach your page.

## Your own commands

Show your CLI without anyone installing it. A command is a function: it gets the
words after its name, and what it returns is printed.

```js
import { defineCommand } from "@terminal-playground/core";

defineCommand("hello", ([who = "you"]) => `Hello, ${who}`);

defineCommand(
  "acme",
  async ([action], sh) => {
    if (action === "init") {
      const name = await sh.ask("Project name: ");
      sh.writeFile("acme.json", JSON.stringify({ name }, null, 2) + "\n");
      return "Created acme.json";
    }
    if (action === "deploy") {
      if (!sh.readFile("acme.json")) throw new Error("no acme.json here: run acme init first");
      sh.print("Building…");
      await sh.sleep(800);
      return "\x1b[32mLive\x1b[0m at https://demo.acme.example";
    }
    sh.error("usage: acme init | deploy");
    return 2;
  },
  { description: "Deploy to Acme" }
);
```

It is one more program of that computer: `acme deploy | tee log.txt`, a script, a
loop, `acme deploy && echo done` and Tab all work with it. Define it in the module
that imports the package, so that it is there before the first terminal opens.

| In `sh` | What it does |
|:---|:---|
| `print(text)`, `write(text)` | Show a line, or text with no line break |
| `error(text)` | A line on standard error |
| `await sleep(ms)` | Wait. <kbd>Ctrl</kbd> <kbd>C</kbd> ends the command there |
| `await ask(prompt, { secret })` | Ask for a line, or `null` after <kbd>Ctrl</kbd> <kbd>D</kbd> |
| `stdin` | What came through a pipe, or `null` |
| `readFile(path)`, `writeFile(path, content)` | The simulated files |
| `cwd`, `env` | Where the visitor is, and their variables |

Return text to print it, a number as the exit status, or throw an `Error` to fail
with its message. Your function runs in your page with all that it can do there, so
treat what visitors type as you would the text of any form.

## What it weighs

The tag alone is 3 KB. The rest is downloaded when a terminal is about to be
seen, compressed:

| `linux` | `git` | `docker` | `kubernetes` |
|:---|:---|:---|:---|
| 0.4 MB | 0.5 MB | 0.6 MB | 0.7 MB |

It works where pages are rendered on a server: importing it there does nothing.
In React before version 19, set `files` as an attribute with JSON.

## License

MIT. [xterm.js](https://xtermjs.org), which draws the terminal, is inside: see
`THIRD-PARTY.md`.
