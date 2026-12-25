/**
 * Commands that whoever embeds the terminal writes, for example to show the CLI
 * of their product. They are ordinary functions, which may be async; the engine
 * runs generators. `toCommand` is the bridge between the two.
 */
import type { Definition } from "./registry";
import { Machine } from "@/lib/machine";
import { ProcessIO, rawText, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { programFile, VirtualFileSystem } from "@/lib/vfs";
import type { Command } from "@/types/types";

type Request = { done: (line: string | null) => void } & ({ sleep: number } | { ask: string; secret?: boolean });

const line = (text: string) => (text.endsWith("\n") ? text : `${text}\n`);

/** Wait at least this long: a pane that changes its size wakes whoever sleeps. */
function* nap(milliseconds: number): Running<void> {
  const end = Date.now() + milliseconds;
  for (let left = milliseconds; left > 0; left = end - Date.now()) yield { wait: left };
}

export const toCommand = ({ name, handler, description = "A command of this page" }: Definition): Command => ({
  name,
  description,
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    // What the function asks for waits here until the shell can do it.
    const requests: Request[] = [];
    let notify = () => {};
    // After Ctrl+C the function may go on by itself, and nobody listens.
    let over = false;

    const say = (text: string, bad = false) => {
      if (over) return;
      (bad ? io.err : io.out).write(rawText(text, bad ? "error" : "output"));
      notify();
    };
    const request = <T extends string | null | void>(what: { sleep: number } | { ask: string; secret?: boolean }) =>
      new Promise<T>((done) => {
        requests.push({ ...what, done: done as Request["done"] });
        notify();
      });

    const finish = (value: string | number | void): number => {
      if (typeof value === "number") return value & 255;
      if (value) say(line(String(value)));
      return 0;
    };
    const fail = (e: unknown): number => {
      say(`${name}: ${e instanceof Error ? e.message : String(e)}\n`, true);
      return 1;
    };

    try {
      const answer = handler(args, {
        print: (text) => say(line(String(text))),
        write: (text) => say(String(text)),
        error: (text) => say(line(String(text)), true),
        sleep: (milliseconds) => request<void>({ sleep: milliseconds }),
        ask: (prompt, options) => request<string | null>({ ask: prompt, secret: options?.secret }),
        stdin: io.in?.rest() ?? null,
        cwd: session.cwd,
        env: { ...session.envVars },
        readFile: (path) => {
          const file = session.getFile(path);
          return file?.type === "file" ? (file.content ?? "") : null;
        },
        writeFile: (path, content) => session.createFile(path, content),
      });
      if (typeof (answer as Promise<unknown>)?.then !== "function") return finish(answer as string);

      let end: { value: string | number | void } | { error: unknown } | undefined;
      const ended = (answer as Promise<string>).then(
        (value) => void (end = { value }),
        (error) => void (end = { error })
      );
      for (;;) {
        const next = requests.shift();
        if (next && "sleep" in next) {
          yield* nap(next.sleep);
          next.done(null);
        } else if (next && "ask" in next) next.done((yield { ask: { prompt: next.ask, secret: next.secret } }) ?? null);
        else if (end) return "error" in end ? fail(end.error) : finish(end.value);
        // Whatever it prints wakes the shell too, which shows it at once.
        else yield { until: Promise.race([ended, new Promise<void>((wake) => (notify = wake))]) };
      }
    } catch (e) {
      // Only what the function threw: Ctrl+C is thrown here as well, and is not an Error.
      if (e instanceof Error) return fail(e);
      throw e;
    } finally {
      over = true;
    }
  },
});

/** Install them, as `make install` does. */
export const installCommands = (vfs: VirtualFileSystem, definitions: Iterable<Definition>): void => {
  for (const definition of definitions) {
    const { name } = definition;
    const path = `/usr/local/bin/${name}`;
    vfs.writeFile(path, programFile(name));
    vfs.chown(path, "root", "root");
    vfs.chmod(path, "-rwxr-xr-x");
    Machine.of(vfs).programs.set(name, toCommand(definition));
  }
};
