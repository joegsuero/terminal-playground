/** less: read a long text a screen at a time, and search in it. */
import type { ProcessIO, Running } from "../process";
import type { ShellSession } from "../ShellSession";
import { cut, expandTabs, isText, KEY, lengthOf, show, sizeOf, STYLE } from "./frame";

export interface PagerOptions {
  /** File name, or what man shows at the bottom. */
  name?: string;
  numbers?: boolean;
  /** Cut long lines instead of folding them. */
  chop?: boolean;
  ignoreCase?: boolean;
  /** Start at the end, or at the first match. */
  start?: "end" | RegExp | number;
  /** The bottom line, in place of the name or ":". */
  prompt?: (line: number, atEnd: boolean) => string;
  /** The text now, for F (follow). */
  reload?: () => string;
}

const HELP = `                   SUMMARY OF LESS COMMANDS

  q  ZZ              Exit.
  j  Down  Enter     Forward one line.        k  Up      Backward one line.
  Space  f  PgDn     Forward one window.      b  PgUp    Backward one window.
  d                  Forward half a window.   u          Backward half a window.
  g  <  Home         First line.              G  >  End  Last line.
  12G                Go to line 12.           50%        Go to 50% of the text.

  /pattern           Search forward.          ?pattern   Search backward.
  n                  Next match.              N          Previous match.
  &pattern           Show only the lines that match (& alone shows all).

  F                  Wait for more text at the end (Ctrl+C stops).
  -N  -S  -i         Line numbers, cut long lines, ignore case: on and off.
  =                  Where this is.

  Press q to go back.`;

const FOLLOW = 500;
// eslint-disable-next-line no-control-regex
const bare = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

const pattern = (text: string, ignoreCase: boolean): RegExp | null => {
  try {
    return new RegExp(text, ignoreCase && text === text.toLowerCase() ? "gi" : "g");
  } catch {
    return null;
  }
};

/** Mark what matches, keeping the colours that were there. */
const highlight = (line: string, regex: RegExp | null): string => {
  if (!regex) return line;
  const plain = bare(line);
  if (plain === line) return line.replace(regex, (m) => (m ? `${STYLE.reverse}${m}${STYLE.reset}` : ""));
  const at = new Set([...plain.matchAll(regex)].flatMap((m) => Array.from({ length: m[0].length }, (_, i) => m.index! + i)));
  if (at.size === 0) return line;
  let n = 0;
  return line.replace(/(\x1b\[[0-9;]*m)|([^])/g, (_, colour, c) => colour ?? (at.has(n++) ? `${STYLE.reverse}${c}\x1b[27m` : c)); // eslint-disable-line no-control-regex
};

export function* pager(text: string, session: ShellSession, options: PagerOptions = {}): Running<void> {
  const o = { ...options };
  let content = text;
  let all = content.replace(/\n$/, "").split("\n").map((l) => expandTabs(l));
  let lines = all;
  let filter: RegExp | null = null;
  let top = 0;
  let left = 0;
  let count = "";
  let message = "";
  let search: RegExp | null = o.start instanceof RegExp ? o.start : null;
  let backwards = false;
  let typing: { kind: string; text: string } | null = null;
  let follow = false;
  /** Its name shows until the first key, as in the real one. */
  let fresh = true;
  let help: { lines: string[]; top: number } | null = null;

  const toggle = (name: "numbers" | "chop" | "ignoreCase") => (o[name] = !o[name]);
  const gutter = () => (o.numbers ? 8 : 0);
  /** The rows each line takes, folded or not. */
  const rowsOf = (i: number, columns: number): string[] => {
    const line = highlight(lines[i], search);
    const width = columns - gutter();
    const number = o.numbers ? `${STYLE.bold}${String(i + 1).padStart(7)}${STYLE.reset} ` : "";
    if (o.chop) return [number + cut(line, width, left)];
    const height = Math.max(1, Math.ceil(lengthOf(line) / width));
    return Array.from({ length: height }, (_, k) => (k === 0 ? number : " ".repeat(gutter())) + cut(line, width, k * width));
  };
  const lastTop = () => {
    const { rows, columns } = sizeOf(session);
    let used = 0;
    let i = lines.length;
    while (i > 0 && (used += rowsOf(i - 1, columns).length) <= rows - 1) i--;
    return i;
  };
  const go = (to: number) => {
    top = Math.max(0, Math.min(to, lastTop()));
  };
  const find = (back: boolean, from: number): boolean => {
    if (!search) {
      message = "No previous regular expression";
      return false;
    }
    for (let i = from; i >= 0 && i < lines.length; i += back ? -1 : 1) {
      search.lastIndex = 0;
      if (!search.test(bare(lines[i]))) continue;
      go(i);
      return true;
    }
    message = "Pattern not found";
    return false;
  };
  const reload = () => {
    const now = o.reload?.();
    if (now === undefined || now === content) return;
    content = now;
    all = lines = content.replace(/\n$/, "").split("\n").map((l) => expandTabs(l));
    filter = null;
  };

  if (o.start === "end") go(Infinity);
  else if (typeof o.start === "number") go(o.start - 1);
  else if (search) find(false, 0);

  for (;;) {
    const { rows, columns } = sizeOf(session);
    const height = rows - 1;
    if (follow) {
      reload();
      go(Infinity);
    }
    const drawn: string[] = [];
    const shown = help ? help.lines : lines;
    let i = help ? help.top : top;
    for (; i < shown.length && drawn.length < height; i++) drawn.push(...(help ? [cut(shown[i], columns)] : rowsOf(i, columns)));
    const atEnd = i >= shown.length && drawn.length <= height;
    while (drawn.length < height) drawn.push(help ? "" : "~");
    const end = `${STYLE.reverse}(END)${STYLE.reset}`;
    const position = o.prompt ? `${STYLE.reverse}${o.prompt(top + 1, atEnd)}${STYLE.reset}` : atEnd ? (fresh && o.name ? `${STYLE.reverse}${o.name} (END)${STYLE.reset}` : end) : fresh && o.name ? `${STYLE.reverse}${o.name}${STYLE.reset}` : ":";
    const bottom = typing ? typing.kind + typing.text : help ? `${STYLE.reverse}HELP -- Press q when done${STYLE.reset}` : follow ? `${STYLE.reverse}Waiting for data... (interrupt to abort)${STYLE.reset}` : message ? `${STYLE.reverse}${message}${STYLE.reset}` : count ? `:${count}` : position;
    const key = yield* show({ lines: [...drawn.slice(0, height), cut(bottom, columns)], cursor: [height, Math.min(columns - 1, lengthOf(bottom))], raw: true }, follow ? FOLLOW : undefined);
    if (key === null) continue;
    message = "";
    fresh = false;

    if (typing) {
      if (key === KEY.escape || key === "\x03" || (key === KEY.backspace && typing.text === "")) typing = null;
      else if (key === KEY.backspace) typing.text = typing.text.slice(0, -1);
      else if (isText(key)) typing.text += key;
      else if (key === KEY.enter) {
        const { kind, text: wanted } = typing;
        typing = null;
        if (kind === "-") continue;
        const regex = wanted ? pattern(wanted, o.ignoreCase ?? false) : kind === "&" ? null : search;
        if (wanted && !regex) message = "Invalid pattern";
        else if (kind === "&") {
          filter = regex;
          lines = filter ? all.filter((l) => ((filter!.lastIndex = 0), filter!.test(bare(l)))) : all;
          if (lines.length === 0) lines = [""];
          top = 0;
        } else {
          search = regex;
          backwards = kind === "?";
          find(backwards, backwards ? top - 1 : wanted ? top : top + 1);
        }
      }
      if (typing?.kind === "-" && typing.text) {
        const option = typing.text;
        typing = null;
        if (option === "N") message = toggle("numbers") ? "Constantly display line numbers" : "Don't use line numbers";
        else if (option === "S") message = toggle("chop") ? "Chop long lines" : "Fold long lines";
        else if (option === "i" || option === "I") message = toggle("ignoreCase") ? "Ignore case in searches" : "Case is significant in searches";
        else message = `There is no -${option} option`;
      }
      continue;
    }
    if (follow) {
      if (key === "\x03" || key === "q") follow = false;
      continue;
    }
    if (help) {
      const last = Math.max(0, help.lines.length - height);
      if (key === "q" || key === "\x03" || key === KEY.escape) help = null;
      else if (key === KEY.down || key === "j" || key === KEY.enter) help.top = Math.min(last, help.top + 1);
      else if (key === KEY.up || key === "k") help.top = Math.max(0, help.top - 1);
      else if (key === " " || key === KEY.pageDown) help.top = Math.min(last, help.top + height);
      else if (key === "b" || key === KEY.pageUp) help.top = Math.max(0, help.top - height);
      continue;
    }
    if (/^\d$/.test(key)) {
      count += key;
      continue;
    }
    const n = count ? Number(count) : undefined;
    count = "";
    switch (key) {
      case "q":
      case "Q":
        return;
      case "Z":
        if ((yield* show({ lines: drawn, raw: true })) === "Z") return;
        break;
      case "j":
      case "e":
      case KEY.down:
      case KEY.enter:
      case "\x0e":
        go(top + (n ?? 1));
        break;
      case "k":
      case "y":
      case KEY.up:
      case "\x10":
        go(top - (n ?? 1));
        break;
      case " ":
      case "f":
      case "\x06":
      case "\x16":
      case KEY.pageDown:
        go(Math.max(top + 1, i - (drawn.length > height ? 1 : 0)));
        break;
      case "b":
      case "\x02":
      case KEY.pageUp:
        go(top - height);
        break;
      case "d":
      case "\x04":
        go(top + Math.floor(height / 2));
        break;
      case "u":
      case "\x15":
        go(top - Math.floor(height / 2));
        break;
      case "g":
      case "<":
      case KEY.home:
        go((n ?? 1) - 1);
        break;
      case "G":
      case ">":
      case KEY.end:
        go(n === undefined ? Infinity : n - 1);
        break;
      case "%":
      case "p":
        go(Math.floor((lines.length * (n ?? 0)) / 100));
        break;
      case KEY.right:
        if (o.chop) left += Math.floor(columns / 2);
        break;
      case KEY.left:
        left = Math.max(0, left - Math.floor(columns / 2));
        break;
      case "/":
      case "?":
      case "&":
      case "-":
        typing = { kind: key, text: "" };
        break;
      case "n":
        find(backwards, top + (backwards ? -1 : 1));
        break;
      case "N":
        find(!backwards, top + (backwards ? 1 : -1));
        break;
      case "F":
        follow = o.reload !== undefined;
        if (!follow) go(Infinity);
        break;
      case "r":
      case "R":
        reload();
        break;
      case "=":
      case "\x07":
        message = `${o.name ?? "Standard input"} lines ${top + 1}-${Math.min(i, lines.length)}/${lines.length} ${Math.round((Math.min(i, lines.length) / lines.length) * 100)}%`;
        break;
      case "h":
      case "H":
        help = { lines: HELP.split("\n"), top: 0 };
        break;
      case "v":
        message = "To edit it, press q and open it with nano or vim";
        break;
    }
  }
}

/** Show a text with the pager when it does not fit, or print it. Like git and man with a short page. */
export function* page(text: string, session: ShellSession, io: ProcessIO, options: PagerOptions = {}): Running<boolean> {
  const { rows, columns } = sizeOf(session);
  const height = text.replace(/\n$/, "").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(lengthOf(expandTabs(l)) / columns)), 0);
  if (!io.interpreter.isLive(io) || height < rows) return false;
  yield* pager(text, session, options);
  return true;
}
