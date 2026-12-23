/** What the database images have in common: files that keep the data, users, and a prompt for statements. */
import type { ContainerSession } from "@/lib/ContainerSession";
import { Interpreter } from "@/lib/interpreter";
import { Input, nowhere } from "@/lib/process";
import type { ProcessIO, Running, Sink } from "@/lib/process";
import { newDirectory, newFile } from "@/lib/vfs";
import type { Command } from "@/types/types";
import { say } from "./serve";
import { splitStatements } from "./sql";

export const program = (name: string, description: string, run: (args: string[], session: ContainerSession, io: ProcessIO) => Running<number | void>): Command => ({
  name,
  description,
  ownHelp: true,
  execute: () => [],
  run,
});

/** Someone is looking at a terminal, and not a pipe or a `docker exec` without -t. */
export const isTerminal = (session: ContainerSession, io: ProcessIO) => session.columns !== undefined && io.interpreter.isLive(io);

/** Files of a server. They are in its volume, so they stay when the container goes. */
export const keepJson = (session: ContainerSession, path: string, mark: string, value: unknown, owner: string) => {
  const dir = path.slice(0, path.lastIndexOf("/"));
  if (!session.vfs.isDir(dir)) session.vfs.put(dir, newDirectory("", "drwx------", owner));
  session.vfs.put(path, newFile("", mark + JSON.stringify(value), owner, "-rw-------"));
};
export const readJson = <T>(session: ContainerSession, path: string, mark: string): T | null => {
  const text = session.vfs.getItem(path)?.content ?? "";
  return text.startsWith(mark) ? (JSON.parse(text.slice(mark.length)) as T) : null;
};

/** chown -R, as the scripts of the images do with what they made. */
export const giveTo = (session: ContainerSession, path: string, owner: string) => {
  session.vfs.chown(path, owner, owner);
  if (session.vfs.isDir(path)) for (const { name } of session.vfs.list(path)) giveTo(session, `${path}/${name}`, owner);
};

/** The scripts of /docker-entrypoint-initdb.d, in order. `sql` runs the text of one, and says whether it went well. */
export function* runInitScripts(session: ContainerSession, io: ProcessIO, announce: (text: string) => void, sql: (text: string, path: string) => boolean): Running<boolean> {
  const dir = "/docker-entrypoint-initdb.d";
  for (const { name } of session.vfs.list(dir).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = `${dir}/${name}`;
    const text = session.vfs.getItem(path)?.content ?? "";
    if (/\.sql$/.test(name)) {
      announce(`running ${path}`);
      const fine = sql(text, path);
      say(io.out, "");
      if (!fine) return false;
    } else if (/\.sh$/.test(name)) {
      announce(`${session.can(path, "x") ? "running" : "sourcing"} ${path}`);
      const shell = new Interpreter(session, nowhere);
      const status = yield* shell.isolated(() => shell.call(["sh", path], { ...io, in: new Input("") }, { functions: false }), io);
      if (status !== 0) return false;
      say(io.out, "");
    } else announce(`ignoring ${path}`);
  }
  return true;
}

/**
 * Read statements at the keyboard, or from a pipe, until the end.
 * @param o.command what is done at once, without a semicolon: \dt, exit. Returns "stop" to leave, or null when it is not one.
 * @param o.run runs a statement. Returns false to stop.
 */
export function* statementPrompt(io: ProcessIO, o: { prompt: (open: boolean) => string; command: (line: string) => "stop" | "done" | null; run: (text: string) => boolean; end?: string }): Running<void> {
  let open = "";
  for (;;) {
    const line = io.in ? io.in.line() : yield { ask: { prompt: o.prompt(open !== "") } };
    if (line === null || line === undefined) {
      if (io.in && open.trim()) o.run(open);
      if (!io.in && o.end) say(io.out as Sink, o.end);
      return;
    }
    if (open === "") {
      const done = o.command(line.trim());
      if (done === "stop") return;
      if (done === "done") continue;
    }
    // \G and \g end a statement too.
    const list = splitStatements(`${open}${open && "\n"}${line.replace(/\\g\s*$/, ";").replace(/\\G\s*$/, "\\G;")}`);
    open = "";
    for (const s of list) {
      if (s.open) {
        // `select 1; \d t`: a command may come after a statement.
        const done = s.text.startsWith("\\") ? o.command(s.text.trim()) : null;
        if (done === "stop") return;
        if (!done) open = s.text;
      } else if (!o.run(s.text)) return;
    }
  }
}
