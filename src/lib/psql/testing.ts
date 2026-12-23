/** For the tests: the playground's computer with its database, and its shell run by a script. */
import type { Terminal } from "@xterm/xterm";
import { compress, startPglite } from "../pg/pglite";
import { createSqlHost } from "../pg/host";
import { PgServer, Saved, ServerOptions } from "../pg/server";
import { SHOP, SHOP_SQL } from "../pg/shop";
import { ReadlineShell } from "../ReadlineShell";
import type { LiveStep } from "../repl";
import { SqlSession } from "../SqlSession";

export const shopServer = (options: Partial<ServerOptions> = {}) => new PgServer({ start: startPglite, compress, seed: { database: SHOP, sql: SHOP_SQL }, ...options });

/** Servers that start on a copy of the shop, which is quicker than making it again. */
export const shopCopies = async (): Promise<() => PgServer> => {
  let saved: Saved | null = null;
  const first = shopServer({ compress: async (data) => data, store: { load: async () => null, save: async (s) => void (saved = s) } });
  await first.start();
  await first.save();
  await first.close();
  return () => shopServer({ store: { load: async () => saved, save: async () => {} } });
};

/** Run a line to its end and return what it printed. */
export const runLine = async (session: SqlSession, line: string): Promise<{ text: string; code?: number }> => {
  const first = session.execute(line);
  const lines = [...first.lines];
  let step: LiveStep = { ...first, next: first.stream?.delay ?? null, done: !first.stream };
  while (!step.done && !step.frame) {
    if (step.until) await step.until;
    else if (step.next) await new Promise((done) => setTimeout(done, step.next!));
    // Nobody types here.
    step = first.stream!.tick(step.ask ? null : undefined);
    lines.push(...step.lines);
  }
  return { text: lines.map((l) => l.content + (l.partial ? "" : "\n")).join(""), code: step.code };
};

/** @param size of the pane: large, so that nothing needs a pager. */
export const openShell = (server: PgServer, size = { columns: 500, rows: 5000 }) => {
  const session = new SqlSession(createSqlHost(), server);
  Object.assign(session.size, size);
  return { server, session, run: (line: string) => runLine(session, line) };
};

/* eslint-disable no-control-regex */
/** What stays on the screen: a line that is drawn again counts once, and colours do not. */
const plain = (text: string) => text.replace(/[^\n]*\r(?:\x1b\[\d+C)?\x1b\[J/g, "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
const KEYS = /\x1b\[[0-9;]*[A-Za-z~]|\x1b[^[]|[^]/gu;
/* eslint-enable no-control-regex */

/** A pane someone types in, with what it shows. */
export const openPane = async (server: PgServer, { columns = 100, rows = 40, session = new SqlSession(createSqlHost(), server) } = {}) => {
  let press: (data: string) => void = () => {};
  let screen = "";
  const runs: { line: string; ok: boolean }[] = [];
  const terminal = {
    cols: columns,
    rows,
    write: (text: string) => void (screen += text),
    focus() {},
    onData: (fn: (data: string) => void) => ((press = fn), { dispose() {} }),
  };
  const shell = new ReadlineShell(terminal as unknown as Terminal, session, { onExit() {}, onUpdate() {}, onCommand: (line, ok) => runs.push({ line, ok }) });
  const inside = shell as unknown as { live: unknown; question: unknown; frame: unknown };
  /** Until it waits for a key. */
  const settle = async () => {
    while (inside.live && !inside.question && !inside.frame) await new Promise((done) => setTimeout(done, 1));
  };
  /** Press keys, one by one, and return what came to the screen. */
  const keys = async (data: string) => {
    screen = "";
    for (const key of data.match(KEYS) ?? []) press(key);
    await settle();
    return plain(screen);
  };
  shell.start(false);
  await settle();
  const opening = plain(screen);
  return { session, runs, keys, opening, settle, dispose: () => shell.dispose(), type: (line: string) => keys(`${line}\r`) };
};
