/** Programs that take the whole pane to show something: less, more and watch. */
import { Command } from "@/types/types";
import { Capture, ProcessIO, Running, rawText } from "@/lib/process";
import { cut, expandTabs, fill, hasScreen, KEY, show, sizeOf, STYLE } from "@/lib/screen/frame";
import { pager } from "@/lib/screen/pager";
import type { ShellSession } from "@/lib/ShellSession";
import { parseFlags, readSources, err } from "./util";

const read = (name: string, args: string[], session: ShellSession, io: ProcessIO) => {
  const names = args.filter((a) => !/^[-+]./.test(a));
  if (names.length === 0 && io.in === null) return { errors: [err(name === "less" ? 'Missing filename ("less --help" for help)' : "more: bad usage\nTry 'more --help' for more information.")], text: null, name: undefined };
  const { sources, problems: errors } = readSources(session, names, io.in?.rest(), (file, reason) => (name === "more" ? `more: cannot open ${file}: ${reason}` : reason === "Is a directory" ? `${file} is a directory` : `${file}: ${reason}`));
  return { errors, text: sources.length > 0 ? sources.map((s) => s.content).join("") : null, name: names[0] };
};

export const less: Command = {
  name: "less",
  description: "Read a text a screen at a time",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { errors, text, name } = read("less", args, session, io);
    io.write(errors);
    if (text === null) return 1;
    if (!hasScreen(io)) return void io.out.write(rawText(text));
    const letters = args.filter((a) => /^-[A-Za-z]/.test(a)).join("");
    const { rows } = sizeOf(session);
    if (letters.includes("F") && text.split("\n").length <= rows) return void io.out.write(rawText(text));
    const start = args.find((a) => a.startsWith("+"))?.slice(1);
    yield* pager(text, session, {
      name,
      numbers: letters.includes("N"),
      chop: letters.includes("S"),
      ignoreCase: /i/i.test(letters),
      start: start === "G" || start === "F" ? "end" : start?.startsWith("/") ? new RegExp(start.slice(1), "g") : start ? Number(start) || undefined : undefined,
      reload: name ? () => session.getFile(name)?.content ?? "" : undefined,
    });
  },
};

export const more: Command = {
  name: "more",
  description: "Show a text one screen after another",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { errors, text } = read("more", args, session, io);
    io.write(errors);
    if (text === null) return 1;
    const lines = text.replace(/\n$/, "").split("\n").map((l) => expandTabs(l));
    if (!hasScreen(io) || lines.length < sizeOf(session).rows) return void io.out.write(rawText(text));
    let top = 0;
    for (;;) {
      const { rows, columns } = sizeOf(session);
      const end = top + rows - 1;
      const key = yield* show({ lines: [...lines.slice(top, end).map((l) => cut(l, columns)), `${STYLE.reverse}--More--(${Math.min(100, Math.round((end / lines.length) * 100))}%)${STYLE.reset}`] });
      if (key === " " || key === "f" || key === KEY.pageDown) top = end;
      else if (key === KEY.enter || key === "j" || key === KEY.down) top++;
      else if (key === "b") top = Math.max(0, top - rows + 1);
      else if (key === "q") break;
      if (top + rows - 1 >= lines.length) break;
    }
    // Like the real one, what was read stays on the screen.
    io.out.write(rawText(lines.slice(top, top + sizeOf(session).rows - 1).join("\n") + "\n"));
  },
};

export const watch: Command = {
  name: "watch",
  description: "Run a command again and again, and show what it prints",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const at = args.findIndex((a, i) => !a.startsWith("-") && !["-n", "--interval"].includes(args[i - 1]));
    const f = parseFlags(at === -1 ? args : args.slice(0, at), { bool: "dtgec", value: "n", longValue: ["interval"] });
    const words = at === -1 ? [] : args.slice(at);
    const seconds = Math.max(0.1, Number((f.get("n", "interval") ?? "2").replace(",", ".")));
    if (words.length === 0) {
      io.write([err("Usage:\n watch [options] command\n\nOptions:\n  -d, --differences      highlight changes between updates\n  -n, --interval <secs>  seconds to wait between updates\n  -t, --no-title         turn off header\n  -g, --chgexit          exit when output from command changes")]);
      return 1;
    }
    if (Number.isNaN(seconds)) {
      io.write([err(`watch: failed to parse argument: '${f.get("n", "interval")}'`)]);
      return 1;
    }
    if (!hasScreen(io)) {
      io.write([err("watch: the output is not a terminal")]);
      return 1;
    }
    const command = words.join(" ");
    const host = session.envVars.HOSTNAME ?? "linux-playground";
    let before: string[] | null = null;
    for (;;) {
      const output = new Capture(io.interpreter.screen);
      yield* io.interpreter.source(command, { in: null, out: output, err: output });
      const { rows, columns } = sizeOf(session);
      const text = output.text.replace(/\n$/, "").split("\n").map((l) => cut(expandTabs(l), columns));
      if (f.has("g", "chgexit") && before && before.join("\n") !== text.join("\n")) return;
      const last = before;
      const shown = f.has("d", "differences") && last ? text.map((l, r) => [...l].map((c, i) => (c !== last[r]?.[i] ? `${STYLE.reverse}${c}${STYLE.reset}` : c)).join("")) : text;
      before = text;
      const left = `Every ${seconds.toFixed(1)}s: ${command}`;
      const right = `${host}: ${new Date().toString().slice(0, 24)}`;
      const title = f.has("t", "no-title") ? [] : [columns > left.length + right.length ? fill(left, columns - right.length) + right : cut(left, columns), ""];
      const until = Date.now() + seconds * 1000;
      const lines = [...title, ...shown].slice(0, rows);
      while (Date.now() < until) if ((yield* show({ lines }, Math.max(1, until - Date.now()))) === "q") return;
    }
  },
};
