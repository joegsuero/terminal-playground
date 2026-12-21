/**
 * A Docker shell session implementing ReplSession. On the host it runs the
 * simulated docker CLI (plus a few shell basics: ls, cat, $(...), &&, ;).
 * After `docker run -it` or `docker exec -it` it is attached to a shell
 * inside the container until `exit`.
 */
import { DockerEngine } from "./DockerEngine";
import { commands, DockerError, DockerOutput, SUBCOMMANDS } from "@/commands/docker";
import { containerPrompt, runInContainer, SHELL_COMMANDS, splitWords } from "@/commands/docker/containerShell";
import { stopContainer } from "@/commands/docker/containers";
import { HELP, usageFor, VERSION_LINE } from "@/commands/docker/system";
import { refString } from "@/commands/docker/util";
import { ReplSession, ExecResult, CompletionResult } from "./repl";
import { TerminalLine } from "@/types/types";
import { generateId } from "./terminalUtils";
import { ANSI } from "./ansi";

/** Files in the host folder the Docker pane starts in. */
const APP_FILES: Record<string, string> = {
  Dockerfile: `FROM node:16-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
EXPOSE 3000
CMD ["npm", "start"]`,
  "package.json": `{
  "name": "app",
  "version": "1.0.0",
  "scripts": { "start": "node server.js" }
}`,
  "server.js": `const http = require("http");
http.createServer((req, res) => res.end("Hello from my-app!")).listen(3000);
console.log("Server listening on port 3000");`,
};

const HOST_COMMANDS = ["docker", "clear", "exit", "help", "ls", "cat", "pwd", "echo", "rm"];

/** Subcommands whose next word is a container. */
const CONTAINER_ARG = ["start", "stop", "restart", "kill", "rm", "logs", "exec", "inspect", "stats", "port", "commit"];
/** Subcommands whose next word is an image. */
const IMAGE_ARG = ["run", "create", "pull", "rmi", "tag", "save"];

interface Attached {
  containerId: string;
  stopOnExit: boolean;
  cwd: string;
}

interface Reply extends DockerOutput {
  clear?: boolean;
  exit?: boolean;
}

/** Split on && and ; outside quotes and $( ). */
const splitCommands = (line: string): { text: string; and: boolean }[] => {
  const parts: { text: string; and: boolean }[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  let and = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === "$" && line[i + 1] === "(") {
      depth++;
      cur += "$(";
      i++;
    } else if (ch === ")" && depth > 0) {
      depth--;
      cur += ch;
    } else if (depth === 0 && (ch === ";" || (ch === "&" && line[i + 1] === "&"))) {
      parts.push({ text: cur, and });
      and = ch === "&";
      if (and) i++;
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push({ text: cur, and });
  return parts.filter((p) => p.text.trim());
};

export class DockerSession implements ReplSession {
  engine: DockerEngine;
  commandHistory: string[] = [];
  private attached: Attached | null = null;

  constructor(engine: DockerEngine) {
    this.engine = engine;
  }

  private line(type: TerminalLine["type"], content: string): TerminalLine {
    return { id: generateId(), type, content, timestamp: new Date() };
  }

  private render(r: Reply): TerminalLine[] {
    const lines: TerminalLine[] = [];
    if (r.out) lines.push(this.line("output", r.out));
    if (r.err) lines.push(this.line("error", r.err));
    if (r.note) lines.push({ ...this.line("output", r.note), segments: [{ text: r.note, color: "note" }] });
    return lines;
  }

  private get container() {
    return this.attached ? this.engine.containers.find((c) => c.id === this.attached!.containerId) : undefined;
  }

  execute(input: string): ExecResult {
    const trimmed = input.trim();
    if (!trimmed) return { lines: [] };
    this.commandHistory.push(trimmed);
    if (trimmed.startsWith("#")) return { lines: [] };

    if (this.attached) return this.executeInContainer(trimmed);

    const lines: TerminalLine[] = [];
    let ok = true;
    for (const part of splitCommands(trimmed)) {
      if (part.and && !ok) break;
      const r = this.runHost(part.text);
      if (r.clear) return { lines: [], clear: true };
      if (r.exit) return { lines, exit: true };
      lines.push(...this.render(r));
      ok = !r.err;
      if (r.attach) {
        this.attached = { ...r.attach, cwd: "/" };
        break;
      }
    }
    return { lines };
  }

  private executeInContainer(line: string): ExecResult {
    const c = this.container;
    if (!c || c.status !== "running") {
      this.attached = null;
      return { lines: this.render({ note: "(the container is no longer running — you are back on the host)" }) };
    }
    if (line === "clear") return { lines: [], clear: true };
    const r = runInContainer(this.engine, c, line, this.attached!.cwd);
    this.attached!.cwd = r.cwd;
    if (r.exit) {
      if (this.attached!.stopOnExit) stopContainer(this.engine, c.id);
      this.attached = null;
      return { lines: [] };
    }
    return { lines: this.render(r) };
  }

  /** Replace $(cmd) and `cmd` with what cmd prints, the way a shell does. */
  private substitute(text: string): { text: string; err?: string } {
    let err: string | undefined;
    const run = (inner: string) => {
      const r = this.runHost(inner);
      if (r.err) err = r.err;
      return (r.out ?? "").split(/\s+/).filter(Boolean).join(" ");
    };
    let out = "";
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "$" && text[i + 1] === "(") {
        let depth = 1;
        let j = i + 2;
        while (j < text.length && depth > 0) {
          if (text[j] === "(") depth++;
          else if (text[j] === ")") depth--;
          j++;
        }
        if (depth > 0) return { text, err: "bash: syntax error: unexpected end of file" };
        out += run(text.slice(i + 2, j - 1));
        i = j - 1;
      } else if (text[i] === "`") {
        const end = text.indexOf("`", i + 1);
        if (end === -1) return { text, err: "bash: unexpected EOF while looking for matching ``'" };
        out += run(text.slice(i + 1, end));
        i = end;
      } else if (text[i] === "'") {
        const end = text.indexOf("'", i + 1);
        const stop = end === -1 ? text.length : end + 1;
        out += text.slice(i, stop);
        i = stop - 1;
      } else {
        out += text[i];
      }
    }
    return { text: out, err };
  }

  private runHost(raw: string): Reply {
    const sub = this.substitute(raw.trim());
    let words = splitWords(sub.text);
    if (!words.length) return { err: sub.err };

    // `docker save img > file.tar` and `docker load < file.tar`.
    const redirect = words.findIndex((w) => w === ">" || w === "<" || w === "|");
    if (redirect !== -1) {
      const [op, file] = [words[redirect], words[redirect + 1]];
      const isSave = words[1] === "save" || (words[1] === "image" && words[2] === "save");
      const isLoad = words[1] === "load" || (words[1] === "image" && words[2] === "load");
      if (op === ">" && isSave && file) words = [...words.slice(0, redirect), "-o", file];
      else if (op === "<" && isLoad && file) words = [...words.slice(0, redirect), "-i", file];
      else {
        return {
          err: `${op === "|" ? "pipes" : "redirects"} are not available in the Docker pane`,
          note: "(this pane simulates the docker CLI only — the Linux environment has the full shell)",
        };
      }
    }

    const result = this.runWords(words);
    return sub.err && !result.err ? { ...result, err: sub.err } : result;
  }

  private runWords(words: string[]): Reply {
    const [cmd, ...args] = words;
    switch (cmd) {
      case "clear":
        return { clear: true };
      case "exit":
        return { exit: true };
      case "help":
        return { out: HELP };
      case "pwd":
        return { out: "/home/user/app" };
      case "echo":
        return { out: args.join(" ") };
      case "ls": {
        const names = [...Object.keys(APP_FILES), ...Object.keys(this.engine.archives)].sort();
        return { out: names.join("  ") };
      }
      case "cat": {
        if (!args.length) return { err: "cat: missing file operand" };
        const out: string[] = [];
        const err: string[] = [];
        for (const f of args) {
          if (APP_FILES[f]) out.push(APP_FILES[f]);
          else if (this.engine.archives[f]) {
            out.push(`(${f} is a tar archive of ${this.engine.archives[f].map(refString).join(", ")} — load it with docker load -i ${f})`);
          } else err.push(`cat: ${f}: No such file or directory`);
        }
        return { out: out.join("\n") || undefined, err: err.join("\n") || undefined };
      }
      case "rm": {
        const files = args.filter((a) => !a.startsWith("-"));
        if (!files.length) return { err: "rm: missing operand" };
        const err: string[] = [];
        for (const f of files) {
          if (this.engine.archives[f]) {
            const rest = { ...this.engine.archives };
            delete rest[f];
            this.engine.archives = rest;
          } else if (APP_FILES[f]) err.push(`rm: cannot remove '${f}': the sample app is read-only here`);
          else err.push(`rm: cannot remove '${f}': No such file or directory`);
        }
        return { err: err.join("\n") || undefined };
      }
      case "docker":
        return this.runDocker(args);
      default:
        return {
          err: `bash: ${cmd}: command not found`,
          note: "(this pane simulates the docker CLI — switch to the Linux environment for other commands)",
        };
    }
  }

  private runDocker(args: string[]): Reply {
    const [sub, ...rest] = args;
    if (!sub || sub === "--help" || sub === "-h") return { out: HELP };
    if (sub === "--version" || sub === "-v") return { out: VERSION_LINE };
    // `docker run IMAGE CMD --help` passes --help to CMD, not to docker.
    if (rest[0] === "--help" || (rest.includes("--help") && !["exec", "run", "create"].includes(sub))) {
      const usage = usageFor(sub);
      if (usage) return { out: usage };
    }
    const handler = commands[sub];
    if (!handler) return { err: `docker: '${sub}' is not a docker command.\nSee 'docker --help'` };
    try {
      const r = handler(rest, this.engine);
      return typeof r === "string" ? { out: r || undefined } : r;
    } catch (e) {
      if (e instanceof DockerError) return { err: e.message };
      throw e;
    }
  }

  prompt(): string {
    const c = this.container;
    if (this.attached && c) {
      return ANSI.bold + containerPrompt(this.engine, c, this.attached.cwd) + ANSI.reset;
    }
    return (
      ANSI.bold + ANSI.brightCyan + "user@docker-playground" + ANSI.reset +
      ":" + ANSI.bold + ANSI.brightBlue + "~/app" + ANSI.reset + "$ "
    );
  }

  welcome(): string {
    return (
      ANSI.bold + "Docker sandbox" + ANSI.reset +
      ANSI.dim + " — a simulated daemon. Pull, run and break containers freely." + ANSI.reset + "\r\n" +
      ANSI.dim + "Type " + ANSI.reset + ANSI.brightCyan + "docker --help" + ANSI.reset +
      ANSI.dim + " for commands · " + ANSI.reset + ANSI.brightCyan + "Ctrl+B %" + ANSI.reset +
      ANSI.dim + " splits the pane." + ANSI.reset +
      "\r\n\r\n"
    );
  }

  getStatus(): string {
    const c = this.container;
    if (this.attached && c) return `inside ${c.name}`;
    const running = this.engine.containers.filter((x) => x.status === "running").length;
    return `${running}/${this.engine.containers.length} running`;
  }

  complete(before: string): CompletionResult {
    const word = before.endsWith(" ") ? "" : before.split(/\s+/).pop() ?? "";
    const segs = before.replace(/^\s+/, "").split(/\s+/).filter(Boolean);
    const prior = before.endsWith(" ") ? segs : segs.slice(0, -1);
    const e = this.engine;
    let options: string[] = [];

    if (this.attached) {
      options = prior.length === 0 ? SHELL_COMMANDS : [];
    } else if (prior.length === 0) {
      options = HOST_COMMANDS;
    } else if (prior[0] === "cat" || prior[0] === "rm") {
      options = [...Object.keys(APP_FILES), ...Object.keys(e.archives)];
    } else if (prior[0] === "docker") {
      const sub = prior[1];
      const positional = prior.slice(2).filter((w) => !w.startsWith("-"));
      if (prior.length === 1) options = SUBCOMMANDS;
      else if (CONTAINER_ARG.includes(sub)) options = e.containers.map((c) => c.name);
      else if (IMAGE_ARG.includes(sub)) {
        options = positional.length === 0 ? e.images.filter((i) => i.repository !== "<none>").map(refString) : [];
      } else if (sub === "system") options = prior.length === 2 ? ["df", "info", "prune"] : [];
      else if (sub === "volume") {
        options =
          prior.length === 2 ? ["create", "inspect", "ls", "prune", "rm"] : ["inspect", "rm"].includes(prior[2]) ? e.volumes.map((v) => v.name) : [];
      } else if (sub === "network") {
        if (prior.length === 2) options = ["connect", "create", "disconnect", "inspect", "ls", "prune", "rm"];
        else if (["inspect", "rm", "connect", "disconnect"].includes(prior[2])) {
          options = positional.length <= 1 ? e.networks.map((n) => n.name) : e.containers.map((c) => c.name);
        }
      } else if (sub === "load") options = Object.keys(e.archives);
    }

    return { word, options: [...new Set(options)].filter((o) => o.startsWith(word)).sort() };
  }
}
