/**
 * vim: modes, motions, operators, text objects, registers, macros, visual
 * selections, search and the common ex commands. It knows nothing about the
 * terminal: `key` feeds it one key and `frame` draws it.
 */
import { cut, fill, Frame, isText, KEY, lengthOf, pasted, STYLE } from "./frame";
import { coloursOf, languageOf } from "./highlight";
import { drawText, heightOf, Position } from "./text";

export interface VimFile {
  /** Write a file. Returns an error in vim's words, or null. */
  save(path: string, content: string): string | null;
  read(path: string): string | null;
}

type Mode = "normal" | "insert" | "replace" | "visual" | "line" | "block";
interface Range {
  from: Position;
  to: Position;
  linewise: boolean;
}
interface Target extends Position {
  linewise?: boolean;
  /** The character it lands on is part of what an operator takes. */
  inclusive?: boolean;
}
interface Register {
  text: string;
  linewise: boolean;
}
type Keys<T = void> = Generator<undefined, T, string>;

const before = (a: Position, b: Position) => a.row < b.row || (a.row === b.row && a.col < b.col);
const kind = (c: string | undefined, big: boolean) => (c === undefined || /\s/.test(c) ? 0 : big || /[\p{L}\p{N}_]/u.test(c) ? 1 : 2);
const PAIRS: Record<string, [string, string]> = { "(": ["(", ")"], ")": ["(", ")"], b: ["(", ")"], "[": ["[", "]"], "]": ["[", "]"], "{": ["{", "}"], "}": ["{", "}"], B: ["{", "}"], "<": ["<", ">"], ">": ["<", ">"] };
const swapCase = (s: string) => [...s].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join("");
const CASES: Record<string, (s: string) => string> = { u: (s) => s.toLowerCase(), U: (s) => s.toUpperCase(), "~": swapCase };
const indentOf = (line: string) => line.match(/^\s*/)![0];

/** A vim pattern as a JavaScript one. */
export const vimPattern = (source: string, flags = "g", ignoreCase = false): RegExp | null => {
  let out = "";
  let very = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      const next = source[++i] ?? "\\";
      if (next === "v") very = true;
      else if (next === "V") very = false;
      else if (next === "c") ignoreCase = true;
      else if (next === "C") ignoreCase = false;
      else if ("<>".includes(next)) out += "\\b";
      else if (next === "=") out += "?";
      else if (!very && "(){}|+?".includes(next)) out += next;
      else out += "\\" + next;
    } else if (!very && "(){}|+?".includes(c)) out += "\\" + c;
    else if (very && "<>".includes(c)) out += "\\b";
    else out += c;
  }
  try {
    return new RegExp(out, flags + (ignoreCase ? "i" : ""));
  } catch {
    return null;
  }
};

const HELP = `*help.txt*  The keys you need most

  Vim has modes. In normal mode the keys are commands; press i to type text
  and Esc to come back.

  :q            leave            :q!       leave without saving
  :w            save             :wq or ZZ save and leave

  h j k l       left, down, up, right (the arrows work too)
  w b e         by words         0 ^ $     start, first letter, end of the line
  gg G 12G      first, last, that line      Ctrl-D Ctrl-U  half a page
  f x  t x      to the next x    %         to the matching bracket

  i a I A o O   type before, after, at the start, at the end, on a new line
  x r~ J        delete, replace, change case, join lines
  dd yy cc p    delete, copy, change a line; paste
  dw ci" dap    an operator (d c y > <) and what it takes: a motion or an object
  u  Ctrl-R     undo, redo       .         repeat the last change
  v V Ctrl-V    select characters, lines, a block

  /text n N     search, next, previous      * the word under the cursor
  :s/a/b/g      replace in the line         :%s/a/b/g  in the whole file
  :set number   show line numbers           :12  go to line 12
  qa ... q @a   record keys in a, play them

  Press q or :q to close this page.`;

export class Vim {
  lines: string[];
  row = 0;
  col = 0;
  mode: Mode = "normal";
  message = "";
  private wrong = false;
  /** Set when it is over: the exit status. */
  closed?: number;

  private saved: string[];
  private want = 0;
  private top = 0;
  private anchor: Position = { row: 0, col: 0 };
  private undoStack: { lines: string[]; at: Position }[] = [];
  private redoStack: { lines: string[]; at: Position }[] = [];
  private registers: Record<string, Register> = {};
  private marks: Record<string, Position> = {};
  private lastFind: { char: string; back: boolean; till: boolean } | null = null;
  private pattern = "";
  private backwards = false;
  private showMatches = false;
  private history: Record<string, string[]> = { ":": [], "/": [] };
  /** The line at the bottom while it is typed: ":wq" or "/word". */
  private typing: { kind: string; text: string; at: number } | null = null;
  /** Keys of a command that is not complete, shown at the bottom right. */
  private partial = "";
  private options = { number: false, relative: false, hlsearch: true, ignorecase: false, smartcase: false, expandtab: false, shiftwidth: 8, tabstop: 8, autoindent: false, wrap: true, syntax: true };
  private size = { rows: 24, columns: 80 };
  private queue: string[] = [];
  private taken: string[] = [];
  private lastChange: string[] = [];
  /** The command works on a selection. */
  private wasVisual = false;
  /** Undo, or another file: what changed is not a change to undo. */
  private settled = false;
  private recording: { name: string; keys: string[] } | null = null;
  private lastMacro = "";
  private intro: boolean;
  private help: { lines: string[]; row: number; col: number; top: number; path: string } | null = null;
  private readonly loop: Keys;

  constructor(
    private path: string,
    content: string | null,
    private readonly file: VimFile,
    private readonly readonly = false,
    line?: number
  ) {
    this.lines = (content ?? "").replace(/\n$/, "").split("\n");
    this.saved = this.lines;
    this.intro = path === "";
    const language = languageOf(path, this.lines[0]);
    if (language === "yaml" || language === "json") Object.assign(this.options, { expandtab: true, shiftwidth: 2, autoindent: true });
    else if (language === "python") Object.assign(this.options, { expandtab: true, shiftwidth: 4, autoindent: true });
    else if (language && !/^git|markdown/.test(language)) this.options.autoindent = true;
    if (path) this.message = content === null ? `"${path}" [New]` : `"${path}"${readonly ? " [readonly]" : ""} ${this.count(content)}`;
    if (line !== undefined) this.row = Math.min(this.lines.length, Math.max(1, line)) - 1;
    this.loop = this.main();
    this.loop.next();
  }

  get dirty(): boolean {
    return this.lines !== this.saved && this.lines.join("\n") !== this.saved.join("\n");
  }

  private count(content: string): string {
    return `${content === "" ? 0 : content.replace(/\n$/, "").split("\n").length}L, ${new TextEncoder().encode(content).length}B`;
  }

  /** Act on a key. A command that is not complete waits for the next one. */
  key(key: string): void {
    // Alt and a letter is Esc and the letter, as the terminal sends it.
    this.queue.push(...(/^\x1b[^[]$/.test(key) ? [KEY.escape, key[1]] : [key])); // eslint-disable-line no-control-regex
    this.recording?.keys.push(key);
    for (let steps = 0; this.queue.length > 0 && this.closed === undefined && steps < 100_000; steps++) {
      const k = this.queue.shift()!;
      this.loop.next(k);
    }
    this.queue = [];
  }

  // ---- The loop ---------------------------------------------------------------

  private *next(): Keys<string> {
    const k = yield;
    this.taken.push(k);
    this.partial += isText(k) ? k : k.length === 1 ? `^${String.fromCharCode(k.charCodeAt(0) ^ 64)}` : "";
    return k;
  }

  private *main(): Keys {
    for (;;) {
      this.taken = [];
      this.partial = "";
      const { lines } = this;
      const at = { row: this.row, col: this.col };
      const visual = this.mode;
      this.wasVisual = visual !== "normal";
      yield* this.command();
      if (this.lines !== lines && !this.settled) {
        this.undoStack.push({ lines, at });
        this.redoStack = [];
        // A change made to a selection cannot be repeated from its keys alone.
        if (visual === "normal" && this.mode === "normal") this.lastChange = [...this.taken];
      }
      this.settled = false;
      this.clamp();
    }
  }

  private clamp() {
    this.row = Math.max(0, Math.min(this.row, this.lines.length - 1));
    const last = this.line.length - (this.mode === "normal" ? 1 : 0);
    this.col = Math.max(0, Math.min(this.col, last));
  }

  private get line(): string {
    return this.lines[this.row] ?? "";
  }

  private say(message: string, wrong = false) {
    this.message = message;
    this.wrong = wrong;
    // An error ends the macro that ran into it.
    if (wrong && /^E\d/.test(message)) this.queue = [];
  }

  private setLines(from: number, count: number, ...lines: string[]) {
    const next = [...this.lines.slice(0, from), ...lines, ...this.lines.slice(from + count)];
    this.lines = next.length === 0 ? [""] : next;
  }

  private setLine(text: string, row = this.row) {
    if (this.lines[row] !== text) this.setLines(row, 1, text);
  }

  private *command(): Keys {
    let k = yield* this.next();
    if (this.message && k !== ":") this.say("");
    this.intro = false;
    let register = '"';
    if (k === '"') {
      register = yield* this.next();
      k = yield* this.next();
    }
    let digits = "";
    while (/^[1-9]$/.test(k) || (digits && k === "0")) {
      digits += k;
      k = yield* this.next();
    }
    const count = digits ? Math.min(Number(digits), 9999) : undefined;
    if (k === KEY.escape || k === "\x03") {
      if (k === "\x03" && this.mode === "normal") this.say("Type  :qa  and press <Enter> to exit Vim");
      if (this.mode !== "normal") this.leaveVisual();
      return;
    }
    if (this.mode !== "normal") return yield* this.visual(k, count, register);

    const paste = pasted(k);
    if (paste !== null) return this.insertText(paste);

    const target = yield* this.motion(k, count);
    if (target) {
      this.go(target, k);
      return;
    }
    const n = count ?? 1;
    switch (k) {
      case "i":
        return yield* this.insert(n);
      case "a":
        this.col = Math.min(this.line.length, this.col + 1);
        return yield* this.insert(n);
      case "I":
        this.col = indentOf(this.line).length;
        return yield* this.insert(n);
      case "A":
        this.col = this.line.length;
        return yield* this.insert(n);
      case "o":
      case "O": {
        const indent = this.options.autoindent ? indentOf(this.line) + (k === "o" && /[:{[(]\s*$/.test(this.line) ? this.shift() : "") : "";
        if (k === "o") this.row++;
        this.setLines(this.row, 0, indent);
        this.col = indent.length;
        return yield* this.insert(n);
      }
      case "R":
        return yield* this.insert(1, true);
      case "x":
      case KEY.delete:
        return this.cutRange({ from: { row: this.row, col: this.col }, to: { row: this.row, col: Math.min(this.line.length, this.col + n) }, linewise: false }, register);
      case "X":
        return this.cutRange({ from: { row: this.row, col: Math.max(0, this.col - n) }, to: { row: this.row, col: this.col }, linewise: false }, register);
      case "s":
        this.cutRange({ from: { row: this.row, col: this.col }, to: { row: this.row, col: Math.min(this.line.length, this.col + n) }, linewise: false }, register);
        return yield* this.insert(1);
      case "S":
        return yield* this.operate("c", { from: { row: this.row, col: 0 }, to: { row: this.row + n - 1, col: 0 }, linewise: true }, register);
      case "D":
      case "C":
      case "Y":
        if (k === "Y") return yield* this.operate("y", { from: { row: this.row, col: 0 }, to: { row: this.row + n - 1, col: 0 }, linewise: true }, register);
        return yield* this.operate(k.toLowerCase(), { from: { row: this.row, col: this.col }, to: { row: this.row, col: this.line.length }, linewise: false }, register);
      case "r": {
        const c = yield* this.next();
        if (c === KEY.escape || this.col + n > this.line.length) return;
        const col = this.col;
        if (c === KEY.enter) {
          this.setLines(this.row, 1, this.line.slice(0, col), this.line.slice(col + n));
          this.row++;
          this.col = 0;
        } else {
          this.setLine(this.line.slice(0, col) + c.repeat(n) + this.line.slice(col + n));
          this.col = col + n - 1;
        }
        return;
      }
      case "~":
        this.setLine(this.line.slice(0, this.col) + swapCase(this.line.slice(this.col, this.col + n)) + this.line.slice(this.col + n));
        this.col += n;
        return;
      case "J":
        this.join(this.row, Math.max(2, n));
        return;
      case "p":
      case "P":
        return this.put(register, k === "P", n);
      case "u":
        for (let i = 0; i < n; i++) this.undo(this.undoStack, this.redoStack, "oldest");
        return;
      case "\x12":
        for (let i = 0; i < n; i++) this.undo(this.redoStack, this.undoStack, "newest");
        return;
      case ".":
        // The keys do it again in the next turns.
        this.queue.unshift(...digits, ...(digits ? this.withoutCount(this.lastChange) : this.lastChange));
        return;
      case "v":
      case "V":
      case "\x16":
        this.anchor = { row: this.row, col: this.col };
        this.mode = k === "v" ? "visual" : k === "V" ? "line" : "block";
        return;
      case ":":
        return yield* this.commandLine(count === undefined ? "" : `.,.+${count - 1}`);
      case "q":
        if (this.recording) {
          this.registers[this.recording.name] = { text: this.recording.keys.slice(0, -1).join(""), linewise: false };
          this.recording = null;
        } else if (this.help) this.closeHelp();
        else {
          const name = yield* this.next();
          if (/^[a-z0-9]$/i.test(name)) this.recording = { name, keys: [] };
        }
        return;
      case "@": {
        let name = yield* this.next();
        if (name === "@") name = this.lastMacro;
        this.lastMacro = name;
        const keys = this.registers[name]?.text;
        // eslint-disable-next-line no-control-regex
        if (keys) this.queue.unshift(...Array.from({ length: n }, () => keys.match(/\x1b\[[0-9;?]*[A-Za-z~]|[^]/gu) ?? []).flat());
        return;
      }
      case "m":
        this.marks[yield* this.next()] = { row: this.row, col: this.col };
        return;
      case "z": {
        const where = yield* this.next();
        if (where === "z") this.top = this.row - Math.floor((this.size.rows - 1) / 2);
        if (where === "t" || where === KEY.enter) this.top = this.row;
        if (where === "b") this.top = this.row - this.size.rows + 2;
        this.top = Math.max(0, this.top);
        return;
      }
      case "Z": {
        const how = yield* this.next();
        if (how === "Z") this.ex("x");
        if (how === "Q") this.ex("q!");
        return;
      }
      case "\x07":
        this.say(`"${this.path || "[No Name]"}"${this.dirty ? " [Modified]" : ""} ${this.lines.length} lines --${Math.round(((this.row + 1) / this.lines.length) * 100)}%--`);
        return;
      case "\x05":
        this.top = Math.min(this.lines.length - 1, this.top + n);
        this.row = Math.max(this.row, this.top);
        return;
      case "\x19":
        this.top = Math.max(0, this.top - n);
        return;
      case "\x01":
      case "\x18": {
        const sign = k === "\x01" ? 1 : -1;
        for (const m of this.line.matchAll(/-?\d+/g)) {
          if (m.index! + m[0].length <= this.col) continue;
          const value = String(Number(m[0]) + sign * n);
          this.setLine(this.line.slice(0, m.index) + value + this.line.slice(m.index! + m[0].length));
          this.col = m.index! + value.length - 1;
          return;
        }
        return;
      }
      case "g": {
        const what = yield* this.next();
        if (what === "J") this.join(this.row, Math.max(2, n), "");
        else if (what === "v") {
          const last = this.marks["<"] && this.marks[">"];
          if (last) {
            this.anchor = { ...this.marks["<"] };
            this.go(this.marks[">"]);
            this.mode = "visual";
          }
        } else if (Object.hasOwn(CASES, what)) return yield* this.operator(`g${what}`, count, register);
        return;
      }
      case "&":
        return void this.ex("s");
    }
    if ("dcy<>=".includes(k) && k.length === 1) return yield* this.operator(k, count, register);
  }

  /** 3. repeats with 3 in place of the count the change had. */
  private withoutCount(keys: string[]): string[] {
    const rest = [...keys];
    while (/^\d$/.test(rest[0])) rest.shift();
    if ("dcy<>".includes(rest[0])) while (/^\d$/.test(rest[1])) rest.splice(1, 1);
    return rest;
  }

  private go(target: Position, key = "") {
    const vertical = ["j", "k", KEY.down, KEY.up, "\x04", "\x15", "\x06", "\x02", KEY.pageDown, KEY.pageUp, "\x0e", "\x10", KEY.enter].includes(key);
    this.row = target.row;
    this.col = target.col;
    if (!vertical || key === KEY.enter) this.want = key === "$" || key === KEY.end ? Infinity : this.col;
  }

  // ---- Motions ----------------------------------------------------------------

  /** The next position where `ok` holds, a character at a time, across lines. */
  private *characters(from: Position, back: boolean): Generator<Position> {
    let { row, col } = from;
    for (;;) {
      if (back) {
        if (--col < 0) {
          if (--row < 0) return;
          col = Math.max(0, this.lines[row].length - 1);
        }
      } else if (++col >= this.lines[row].length) {
        if (++row >= this.lines.length) return;
        col = 0;
      }
      yield { row, col };
    }
  }

  private wordForward(from: Position, big: boolean): Position {
    let last = kind(this.lines[from.row][from.col], big);
    let row = from.row;
    for (const p of this.characters(from, false)) {
      const now = kind(this.lines[p.row][p.col], big);
      if (p.row !== row) {
        // An empty line is a word.
        if (this.lines[p.row] === "") return p;
        last = 0;
        row = p.row;
      }
      if (now !== 0 && now !== last) return p;
      last = now;
    }
    const end = this.lines.length - 1;
    return { row: end, col: this.lines[end].length };
  }

  private wordEnd(from: Position, big: boolean): Position {
    let found: Position | null = null;
    for (const p of this.characters(from, false)) {
      const now = kind(this.lines[p.row][p.col], big);
      if (found && (p.row !== found.row || now !== kind(this.lines[found.row][found.col], big))) return found;
      if (now !== 0) found = p;
    }
    return found ?? from;
  }

  private wordBack(from: Position, big: boolean): Position {
    let found: Position | null = null;
    for (const p of this.characters(from, true)) {
      const now = kind(this.lines[p.row][p.col], big);
      if (found && (p.row !== found.row || now !== kind(this.lines[found.row][found.col], big))) return found;
      if (now !== 0) found = p;
      else if (!found && this.lines[p.row] === "") return p;
    }
    return found ?? { row: 0, col: 0 };
  }

  private bracket(): Target | null {
    const at = this.line.slice(this.col).search(/[()[\]{}]/);
    if (at === -1) return null;
    const col = this.col + at;
    const c = this.line[col];
    const [open, close] = PAIRS[c];
    const back = c === close;
    let depth = 1;
    for (const p of this.characters({ row: this.row, col }, back)) {
      const now = this.lines[p.row][p.col];
      if (now === c) depth++;
      else if (now === (back ? open : close) && --depth === 0) return { ...p, inclusive: true };
    }
    return null;
  }

  private findChar(char: string, back: boolean, till: boolean, count: number): Target | null {
    let col = this.col;
    for (let i = 0; i < count; i++) {
      const start = back ? col - 1 - (till && i === 0 && this.line[col - 1] === char && this.lastFind?.char === char && this.repeatingFind ? 1 : 0) : col + 1 + (till && i === 0 && this.repeatingFind && this.line[col + 1] === char ? 1 : 0);
      const found = back ? (start < 0 ? -1 : this.line.lastIndexOf(char, start)) : this.line.indexOf(char, start);
      if (found === -1) return null;
      col = found;
    }
    return { row: this.row, col: till ? col + (back ? 1 : -1) : col, inclusive: !back };
  }
  private repeatingFind = false;

  private regex(): RegExp | null {
    const smart = this.options.ignorecase && !(this.options.smartcase && /[A-Z]/.test(this.pattern));
    return this.pattern ? vimPattern(this.pattern, "g", smart) : null;
  }

  private find(back: boolean, from: Position = { row: this.row, col: this.col }): Position | null {
    const regex = this.regex();
    if (!regex) return null;
    const total = this.lines.length;
    for (let i = 0; i <= total; i++) {
      const row = (((from.row + (back ? -i : i)) % total) + total) % total;
      const all = [...this.lines[row].matchAll(regex)].map((m) => m.index!);
      const usable = i === 0 ? all.filter((c) => (back ? c < from.col : c > from.col)) : i === total ? all.filter((c) => (back ? c >= from.col : c <= from.col)) : all;
      if (usable.length === 0) continue;
      const col = back ? usable[usable.length - 1] : usable[0];
      const wrapped = back ? row > from.row || (i === total) : row < from.row || i === total;
      if (wrapped) this.say(back ? "search hit TOP, continuing at BOTTOM" : "search hit BOTTOM, continuing at TOP", true);
      return { row, col };
    }
    return null;
  }

  private *search(back: boolean, count: number): Keys<Target | null> {
    const text = yield* this.readLine(back ? "?" : "/");
    if (text === null) return null;
    if (text) this.pattern = text;
    this.backwards = back;
    this.showMatches = true;
    return this.again(false, count);
  }

  private again(opposite: boolean, count: number): Target | null {
    let at: Position | null = { row: this.row, col: this.col };
    for (let i = 0; i < count && at; i++) at = this.find(this.backwards !== opposite, at);
    this.showMatches = true;
    if (!at) this.say(this.pattern ? `E486: Pattern not found: ${this.pattern}` : "E35: No previous regular expression", true);
    return at;
  }

  /** Where a key goes, or null when it is not a motion (or goes nowhere). */
  private *motion(k: string, count: number | undefined, operator = false): Keys<Target | null> {
    const n = count ?? 1;
    const { row, col, line } = this;
    const lastRow = this.lines.length - 1;
    const down = (r: number): Target => {
      const to = Math.max(0, Math.min(lastRow, r));
      return { row: to, col: Math.max(0, Math.min(this.want, this.lines[to].length - (this.mode === "normal" ? 1 : 0))), linewise: true };
    };
    const first = (r: number): Target => ({ row: Math.max(0, Math.min(lastRow, r)), col: indentOf(this.lines[Math.max(0, Math.min(lastRow, r))]).length, linewise: true });
    const repeat = (step: (p: Position) => Position): Position => {
      let p: Position = { row, col };
      for (let i = 0; i < n; i++) p = step(p);
      return p;
    };
    const page = Math.max(1, this.size.rows - 1);
    switch (k) {
      case "h":
      case KEY.left:
      case KEY.backspace:
        return { row, col: Math.max(0, col - n) };
      case "l":
      case KEY.right:
      case " ":
        return { row, col: Math.min(line.length - (operator || this.mode !== "normal" ? 0 : 1), col + n) };
      case "j":
      case KEY.down:
      case "\x0e":
        if (row === lastRow) this.queue = []; // the end of a macro, too
        return operator && row + n > lastRow ? null : down(row + n);
      case "k":
      case KEY.up:
      case "\x10":
        return operator && row - n < 0 ? null : down(row - n);
      case "+":
      case KEY.enter:
        return first(row + n);
      case "-":
        return first(row - n);
      case "0":
      case KEY.home:
        return { row, col: 0 };
      case "^":
        return { ...first(row), linewise: false };
      case "_":
        return first(row + n - 1);
      case "$":
      case KEY.end: {
        const r = Math.min(lastRow, row + n - 1);
        return { row: r, col: Math.max(0, this.lines[r].length - 1), inclusive: this.lines[r].length > 0 };
      }
      case "|":
        return { row, col: n - 1 };
      case "w":
      case "W": {
        const to = repeat((p) => this.wordForward(p, k === "W"));
        // dw on the last word of a line leaves the next line alone.
        if (operator && to.row > row && to.col <= indentOf(this.lines[to.row]).length) return { row: to.row - 1, col: this.lines[to.row - 1].length };
        return to;
      }
      case "\x1b[1;5C":
        return repeat((p) => this.wordForward(p, true));
      case "\x1b[1;5D":
        return repeat((p) => this.wordBack(p, true));
      case "b":
      case "B":
        return repeat((p) => this.wordBack(p, k === "B"));
      case "e":
      case "E":
        return { ...repeat((p) => this.wordEnd(p, k === "E")), inclusive: true };
      case "G":
        return first(count === undefined ? lastRow : count - 1);
      case "%":
        return count === undefined ? this.bracket() : first(Math.ceil((count * this.lines.length) / 100) - 1);
      case "H":
        return first(this.top + n - 1);
      case "M":
        return first(Math.floor((this.top + Math.min(lastRow, this.top + page - 1)) / 2));
      case "L":
        return first(Math.min(lastRow, this.top + page - 1) - n + 1);
      case "\x04":
      case "\x15": {
        const half = Math.floor(page / 2);
        const by = k === "\x04" ? half : -half;
        this.top = Math.max(0, Math.min(Math.max(0, lastRow - 1), this.top + by));
        return down(row + by);
      }
      case "\x06":
      case KEY.pageDown:
        this.top = Math.min(lastRow, this.top + (page - 2) * n);
        return down(Math.max(row, this.top));
      case "\x02":
      case KEY.pageUp:
        this.top = Math.max(0, this.top - (page - 2) * n);
        return down(Math.min(row, this.top + page - 1));
      case "}":
      case "{": {
        const step = k === "}" ? 1 : -1;
        let r = row;
        for (let i = 0; i < n; i++) {
          while (this.lines[r] === "" && r > 0 && r < lastRow) r += step;
          while (r >= 0 && r <= lastRow && this.lines[r] !== "") r += step;
        }
        return r > lastRow ? { row: lastRow, col: this.lines[lastRow].length } : { row: Math.max(0, r), col: 0 };
      }
      case "f":
      case "F":
      case "t":
      case "T": {
        const char = yield* this.next();
        if (char === KEY.escape) return null;
        this.lastFind = { char, back: k === "F" || k === "T", till: k === "t" || k === "T" };
        this.repeatingFind = false;
        return this.findChar(char, this.lastFind.back, this.lastFind.till, n);
      }
      case ";":
      case ",": {
        if (!this.lastFind) return null;
        const { char, back, till } = this.lastFind;
        this.repeatingFind = true;
        return this.findChar(char, back !== (k === ","), till, n);
      }
      case "/":
      case "?":
        return yield* this.search(k === "?", n);
      case "n":
      case "N":
        return this.again(k === "N", n);
      case "*":
      case "#": {
        const word = [...line.matchAll(/[\p{L}\p{N}_]+/gu)].find((m) => m.index! + m[0].length > col);
        if (!word) return this.say("E348: No string under cursor", true), null;
        this.pattern = `\\<${word[0]}\\>`;
        this.backwards = k === "#";
        this.showMatches = true;
        return this.find(this.backwards, { row, col: word.index! });
      }
      case "'":
      case "`": {
        const mark = this.marks[yield* this.next()];
        if (!mark) return this.say("E20: Mark not set", true), null;
        return k === "'" ? first(mark.row) : mark;
      }
      case "g": {
        // Only gg, ge and g_ are motions: give the rest back.
        const { taken, partial } = this;
        const what = yield* this.next();
        if (what === "g") return first((count ?? 1) - 1);
        if (what === "_") return { row, col: Math.max(0, line.trimEnd().length - 1), inclusive: true };
        if (what === "j" || what === "k") return down(row + (what === "j" ? n : -n));
        this.queue.unshift(what);
        this.taken = taken.slice(0, -1);
        this.partial = partial;
        return null;
      }
    }
    return null;
  }

  /** The text object after i or a: iw, a", i(, ip... */
  private object(around: boolean, what: string, count: number): Range | null {
    const { row, col, line } = this;
    if (what === "w" || what === "W") {
      const big = what === "W";
      const same = (a: number) => kind(line[a], big) === kind(line[col], big);
      let from = col;
      let to = col + 1;
      while (from > 0 && same(from - 1)) from--;
      while (to < line.length && same(to)) to++;
      // On a space, "a word" is the space and the word after it.
      if (around && kind(line[col], big) === 0 && to < line.length) {
        const k = kind(line[to], big);
        while (to < line.length && kind(line[to], big) === k) to++;
        return { from: { row, col: from }, to: { row, col: to }, linewise: false };
      }
      for (let i = 1; i < count && to < line.length; i++) {
        const k = kind(line[to], big);
        while (to < line.length && kind(line[to], big) === k) to++;
      }
      if (around) {
        const end = to;
        while (to < line.length && /\s/.test(line[to])) to++;
        if (to === end) while (from > 0 && /\s/.test(line[from - 1])) from--;
      }
      return { from: { row, col: from }, to: { row, col: to }, linewise: false };
    }
    if (what === "p") {
      const empty = (r: number) => /^\s*$/.test(this.lines[r]);
      let from = row;
      let to = row;
      while (from > 0 && empty(from - 1) === empty(row)) from--;
      while (to < this.lines.length - 1 && empty(to + 1) === empty(row)) to++;
      if (around) while (to < this.lines.length - 1 && empty(to + 1) !== empty(row)) to++;
      return { from: { row: from, col: 0 }, to: { row: to, col: 0 }, linewise: true };
    }
    if (`"'\``.includes(what)) {
      const at = [...line].flatMap((c, i) => (c === what && line[i - 1] !== "\\" ? [i] : []));
      for (let i = 0; i + 1 < at.length; i += 2) {
        if (at[i + 1] < col) continue;
        let to = at[i + 1] + (around ? 1 : 0);
        if (around) while (/\s/.test(line[to] ?? "x")) to++;
        return { from: { row, col: at[i] + (around ? 0 : 1) }, to: { row, col: to }, linewise: false };
      }
      return null;
    }
    const pair = Object.hasOwn(PAIRS, what) ? PAIRS[what] : null;
    if (what === "t") return this.tag(around);
    if (!pair) return null;
    const [open, close] = pair;
    const reach = (from: Position, back: boolean): Position | null => {
      let depth = 1;
      for (const p of this.characters(from, back)) {
        const c = this.lines[p.row][p.col];
        if (c === (back ? close : open)) depth++;
        if (c === (back ? open : close) && --depth === 0) return p;
      }
      return null;
    };
    const start = line[col] === open ? { row, col } : reach({ row, col }, true);
    const end = line[col] === close ? { row, col } : start && reach(start, false);
    if (!start || !end) return null;
    if (around) return { from: start, to: { row: end.row, col: end.col + 1 }, linewise: false };
    // i{ of a block takes whole lines, without the ones the braces are on.
    if (end.row > start.row + 1 && start.col === this.lines[start.row].trimEnd().length - 1 && /^\s*$/.test(this.lines[end.row].slice(0, end.col)))
      return { from: { row: start.row + 1, col: 0 }, to: { row: end.row - 1, col: 0 }, linewise: true };
    return { from: { row: start.row, col: start.col + 1 }, to: end, linewise: false };
  }

  private tag(around: boolean): Range | null {
    const text = this.lines.join("\n");
    const offset = this.lines.slice(0, this.row).reduce((n, l) => n + l.length + 1, 0) + this.col;
    const place = (o: number): Position => {
      const head = text.slice(0, o).split("\n");
      return { row: head.length - 1, col: head[head.length - 1].length };
    };
    const stack: { name: string; from: number; inner: number }[] = [];
    for (const m of text.matchAll(/<(\/?)([A-Za-z][\w-]*)[^>]*?(\/?)>/g)) {
      if (m[3]) continue;
      if (!m[1]) stack.push({ name: m[2], from: m.index!, inner: m.index! + m[0].length });
      else {
        const open = stack.pop();
        if (open?.name !== m[2]) continue;
        const end = m.index! + m[0].length;
        if (open.from <= offset && end > offset) return { from: place(around ? open.from : open.inner), to: place(around ? end : m.index!), linewise: false };
      }
    }
    return null;
  }

  // ---- Operators ----------------------------------------------------------------

  private *operator(op: string, count: number | undefined, register: string): Keys<void> {
    let k = yield* this.next();
    let digits = "";
    while (/^[1-9]$/.test(k) || (digits && k === "0")) {
      digits += k;
      k = yield* this.next();
    }
    const total = digits || count !== undefined ? (Number(digits) || 1) * (count ?? 1) : undefined;
    if (k === op || (op.startsWith("g") && k === op[1])) {
      const last = this.row + (total ?? 1) - 1;
      if (last >= this.lines.length && (total ?? 1) > this.lines.length - this.row && op !== "y") return yield* this.operate(op, { from: { row: this.row, col: 0 }, to: { row: this.lines.length - 1, col: 0 }, linewise: true }, register);
      return yield* this.operate(op, { from: { row: this.row, col: 0 }, to: { row: last, col: 0 }, linewise: true }, register);
    }
    if (k === "i" || k === "a") {
      const range = this.object(k === "a", yield* this.next(), total ?? 1);
      if (range) yield* this.operate(op, range, register);
      return;
    }
    if (op === "d" && (k === "w" || k === "W") && this.line === "" && this.row < this.lines.length - 1) return yield* this.operate(op, { from: { row: this.row, col: 0 }, to: { row: this.row, col: 0 }, linewise: true }, register);
    // cw changes to the end of the word: the space after it stays.
    if (op === "c" && (k === "w" || k === "W") && kind(this.line[this.col], false) !== 0) k = k === "w" ? "e" : "E";
    const endOfWord = op === "c" && (k === "e" || k === "E") && kind(this.line[this.col], k === "E") !== kind(this.line[this.col + 1], k === "E") && (total ?? 1) === 1 && this.taken[this.taken.length - 1].toLowerCase() === "w";
    const target = endOfWord ? { row: this.row, col: this.col, inclusive: true } : yield* this.motion(k, total, true);
    if (!target) return;
    const here: Position = { row: this.row, col: this.col };
    const [from, to] = before(target, here) ? [target, here] : [here, target];
    let end = (target as Target).inclusive ? { row: to.row, col: to.col + 1 } : to;
    // d} from the start of a line takes whole lines, and not the empty one.
    if (!(target as Target).inclusive && !(target as Target).linewise && to.row > from.row && to.col === 0) {
      if (from.col <= indentOf(this.lines[from.row]).length) return yield* this.operate(op, { from: { row: from.row, col: 0 }, to: { row: to.row - 1, col: 0 }, linewise: true }, register);
      end = { row: to.row - 1, col: this.lines[to.row - 1].length };
    }
    yield* this.operate(op, { from: { row: from.row, col: from.col }, to: end, linewise: (target as Target).linewise ?? false }, register);
  }

  private textOf(r: Range): string {
    if (r.linewise) return this.lines.slice(r.from.row, r.to.row + 1).join("\n");
    if (r.from.row === r.to.row) return this.lines[r.from.row].slice(r.from.col, r.to.col);
    return [this.lines[r.from.row].slice(r.from.col), ...this.lines.slice(r.from.row + 1, r.to.row), this.lines[r.to.row].slice(0, r.to.col)].join("\n");
  }

  private keep(r: Range, register: string, yanked: boolean) {
    const value = { text: this.textOf(r), linewise: r.linewise };
    if (register === "_") return;
    if (/^[A-Z]$/.test(register)) {
      const old = this.registers[register.toLowerCase()];
      this.registers[register.toLowerCase()] = { text: (old ? old.text + (value.linewise ? "\n" : "") : "") + value.text, linewise: value.linewise || (old?.linewise ?? false) };
    } else this.registers[register] = value;
    if (!yanked && register === '"') {
      if (value.linewise || value.text.includes("\n")) {
        for (let i = 9; i > 1; i--) if (this.registers[i - 1]) this.registers[i] = this.registers[i - 1];
        this.registers["1"] = value;
      } else this.registers["-"] = value;
    }
    this.registers['"'] = value;
    if (yanked) this.registers["0"] = value;
    const count = r.to.row - r.from.row + 1;
    if (r.linewise && count > 2) this.say(yanked ? `${count} lines yanked` : `${count} fewer lines`);
  }

  private cutRange(r: Range, register: string) {
    this.keep(r, register, false);
    if (r.linewise) {
      this.setLines(r.from.row, r.to.row - r.from.row + 1);
      this.row = Math.min(r.from.row, this.lines.length - 1);
      this.col = indentOf(this.line).length;
    } else {
      if (r.from.row !== r.to.row || r.from.col !== r.to.col) this.setLines(r.from.row, r.to.row - r.from.row + 1, this.lines[r.from.row].slice(0, r.from.col) + this.lines[r.to.row].slice(r.to.col));
      this.row = r.from.row;
      this.col = r.from.col;
    }
    this.want = this.col;
  }

  private shift(): string {
    return this.options.expandtab ? " ".repeat(this.options.shiftwidth) : "\t";
  }

  private *operate(op: string, range: Range, register: string): Keys<void> {
    const r = { ...range, to: { ...range.to, row: Math.min(range.to.row, this.lines.length - 1) } };
    if (op === "y") {
      this.keep(r, register, true);
      this.row = r.from.row;
      if (!r.linewise) this.col = r.from.col;
      return;
    }
    if (op === "d") {
      // Nothing left on either side of several lines: the lines go whole.
      if (!r.linewise && r.to.row > r.from.row && this.mode === "normal" && !this.wasVisual && this.lines[r.from.row].slice(0, r.from.col).trim() === "" && this.lines[r.to.row].slice(r.to.col).trim() === "") r.linewise = true;
      return this.cutRange(r, register);
    }
    if (op === "c") {
      if (r.linewise) {
        const indent = this.options.autoindent ? indentOf(this.lines[r.from.row]) : "";
        this.keep(r, register, false);
        this.say("");
        this.setLines(r.from.row, r.to.row - r.from.row + 1, indent);
        this.row = r.from.row;
        this.col = indent.length;
      } else this.cutRange(r, register);
      return void (yield* this.insert(1));
    }
    if (op === ">" || op === "<" || op === "=") {
      const { shiftwidth, tabstop } = this.options;
      const step = op === ">" ? 1 : op === "<" ? -1 : 0;
      const changed = this.lines.slice(r.from.row, r.to.row + 1).map((l) => this.reindent(l, step * shiftwidth, tabstop));
      if (step !== 0) this.setLines(r.from.row, changed.length, ...changed);
      this.row = r.from.row;
      this.col = indentOf(this.line).length;
      return;
    }
    const how = CASES[op[1]];
    if (!how) return;
    if (r.linewise) {
      this.setLines(r.from.row, r.to.row - r.from.row + 1, ...this.lines.slice(r.from.row, r.to.row + 1).map(how));
      this.col = 0;
    } else {
      const changed = (this.lines[r.from.row].slice(0, r.from.col) + how(this.textOf(r)) + this.lines[r.to.row].slice(r.to.col)).split("\n");
      this.setLines(r.from.row, r.to.row - r.from.row + 1, ...changed);
      this.col = r.from.col;
    }
    this.row = r.from.row;
  }

  private reindent(line: string, by: number, tabstop: number): string {
    if (line.trim() === "") return line;
    const old = [...indentOf(line)].reduce((n, c) => (c === "\t" ? n + tabstop - (n % tabstop) : n + 1), 0);
    const now = Math.max(0, old + by);
    return (this.options.expandtab ? " ".repeat(now) : "\t".repeat(Math.floor(now / tabstop)) + " ".repeat(now % tabstop)) + line.trimStart();
  }

  private join(row: number, count: number, glue = " ") {
    const last = Math.min(this.lines.length - 1, row + count - 1);
    if (last <= row) return;
    let text = this.lines[row];
    let col = text.length;
    for (const l of this.lines.slice(row + 1, last + 1)) {
      const next = glue ? l.trimStart() : l;
      const space = glue && next !== "" && !/\s$/.test(text) && !next.startsWith(")") && text !== "" ? (/[.!?]$/.test(text) ? "  " : " ") : "";
      col = Math.max(0, text.length - (space || !glue ? 0 : 1));
      text += space + next;
    }
    this.setLines(row, last - row + 1, text);
    this.row = row;
    this.col = col;
  }

  private put(register: string, above: boolean, count: number) {
    const value = this.registers[register];
    if (!value) return this.say(`E353: Nothing in register ${register}`, true);
    const text = Array.from({ length: count }, () => value.text).join(value.linewise ? "\n" : "");
    if (value.linewise) {
      const at = this.row + (above ? 0 : 1);
      this.setLines(at, 0, ...text.split("\n"));
      this.row = at;
      this.col = indentOf(this.line).length;
      return;
    }
    const col = above || this.line === "" ? this.col : this.col + 1;
    const added = text.split("\n");
    const whole = (this.line.slice(0, col) + text + this.line.slice(col)).split("\n");
    this.setLines(this.row, 1, ...whole);
    this.col = added.length === 1 ? col + text.length - 1 : col;
  }

  private undo(from: { lines: string[]; at: Position }[], to: { lines: string[]; at: Position }[], end: string) {
    this.settled = true;
    const last = from.pop();
    if (!last) return this.say(`Already at ${end} change`);
    to.push({ lines: this.lines, at: last.at });
    const change = this.lines.length - last.lines.length;
    this.lines = last.lines;
    this.row = last.at.row;
    this.col = last.at.col;
    const n = Math.abs(change);
    this.say(change === 0 ? "1 change" : change > 0 ? (n === 1 ? "1 line less" : `${n} fewer lines`) : n === 1 ? "1 more line" : `${n} more lines`);
  }

  // ---- Insert mode ----------------------------------------------------------------

  private insertText(text: string) {
    const parts = (this.line.slice(0, this.col) + text + this.line.slice(this.col)).split("\n");
    const added = text.split("\n");
    this.setLines(this.row, 1, ...parts);
    this.row += added.length - 1;
    this.col = added.length === 1 ? this.col + text.length : added[added.length - 1].length;
  }

  private *insert(count: number, replace = false): Keys<void> {
    this.mode = replace ? "replace" : "insert";
    this.say("");
    let typed = "";
    let start = { row: this.row, col: this.col };
    const under = replace ? this.line : "";
    /** Ctrl+U and Ctrl+W stop first at what was there before. */
    const typedFrom = () => (this.row === start.row && this.col > start.col ? start.col : 0);
    for (;;) {
      this.partial = "";
      const k = yield* this.next();
      const { col, line } = this;
      const paste = pasted(k);
      if (k === KEY.escape || k === "\x03") break;
      if (paste !== null) this.insertText(paste);
      else if (isText(k)) {
        typed += k;
        if (replace && col < line.length) {
          this.setLine(line.slice(0, col) + k + line.slice(col + 1));
          this.col += k.length;
        } else this.insertText(k);
      } else if (k === "\t") {
        const width = this.options.expandtab ? this.options.shiftwidth - (col % this.options.shiftwidth) : 0;
        const tab = width ? " ".repeat(width) : "\t";
        typed += tab;
        this.insertText(tab);
      } else if (k === KEY.enter) {
        typed += "\n";
        const indent = this.options.autoindent ? indentOf(line.slice(0, col)) + (/[:{[(]\s*$/.test(line.slice(0, col)) && col > 0 ? this.shift() : "") : "";
        // A line with nothing but its indent keeps nothing.
        const head = this.options.autoindent && line.slice(0, col).trim() === "" ? "" : line.slice(0, col);
        this.setLines(this.row, 1, head, indent + (this.options.autoindent ? line.slice(col).trimStart() : line.slice(col)));
        this.row++;
        this.col = indent.length;
      } else if (k === KEY.backspace) {
        typed = typed.slice(0, -1);
        if (replace) {
          if (col > 0) {
            this.setLine(line.slice(0, col - 1) + (under[col - 1] ?? "") + line.slice(col));
            this.col--;
          }
        } else if (col > 0) {
          const { shiftwidth, expandtab } = this.options;
          const indent = expandtab && line.slice(0, col).trim() === "" ? ((col - 1) % shiftwidth) + 1 : 1;
          this.setLine(line.slice(0, col - indent) + line.slice(col));
          this.col -= indent;
        } else if (this.row > 0) {
          const above = this.lines[this.row - 1];
          this.setLines(this.row - 1, 2, above + line);
          this.row--;
          this.col = above.length;
        }
      } else if (k === KEY.delete) {
        if (col < line.length) this.setLine(line.slice(0, col) + line.slice(col + 1));
        else if (this.row < this.lines.length - 1) this.setLines(this.row, 2, line + this.lines[this.row + 1]);
      } else if (k === "\x17") {
        const word = Math.max(line.slice(0, col).search(/(?:[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]+)?\s*$/u), typedFrom());
        this.setLine(line.slice(0, word) + line.slice(col));
        this.col = word;
      } else if (k === "\x15") {
        const from = typedFrom();
        this.setLine(line.slice(0, from) + line.slice(col));
        this.col = from;
      } else if (k === "\x12") {
        const value = this.registers[yield* this.next()];
        if (value) this.insertText(value.text + (value.linewise ? "\n" : ""));
      } else if (k === "\x0e" || k === "\x10") this.completeWord();
      else {
        const target = k.length > 1 ? yield* this.motion(k, undefined) : null;
        if (target) {
          this.go(target, k);
          if (k === KEY.end) this.col = this.line.length;
          this.row = Math.min(this.row, this.lines.length - 1);
          this.col = Math.min(this.col, this.line.length);
          count = 1;
          start = { row: this.row, col: this.col };
        }
      }
    }
    for (let i = 1; i < count; i++) this.insertText(typed);
    this.mode = "normal";
    if (this.line.trim() === "" && this.options.autoindent && typed === "") this.setLine("");
    this.col = Math.max(0, this.col - 1);
    this.want = this.col;
  }

  /** Ctrl+N: finish the word with one from the file. */
  private completeWord() {
    const start = this.line.slice(0, this.col).match(/[\p{L}\p{N}_]+$/u)?.[0];
    if (!start) return;
    const words = [...new Set(this.lines.join("\n").match(/[\p{L}\p{N}_]+/gu))].filter((w) => w.startsWith(start) && w !== start);
    if (words.length === 0) return this.say("-- Keyword completion (^N^P) Pattern not found", true);
    this.insertText(words[0].slice(start.length));
  }

  // ---- Visual mode ----------------------------------------------------------------

  private leaveVisual() {
    const [a, b] = before(this.anchor, this) ? [this.anchor, { row: this.row, col: this.col }] : [{ row: this.row, col: this.col }, this.anchor];
    this.marks["<"] = a;
    this.marks[">"] = b;
    this.mode = "normal";
  }

  private get selection(): Range {
    const here = { row: this.row, col: this.col };
    const [from, to] = before(this.anchor, here) ? [this.anchor, here] : [here, this.anchor];
    // After $ the line break is selected too.
    if (this.mode === "visual" && this.want === Infinity && to.row === this.row && to.row < this.lines.length - 1) return { from: { ...from }, to: { row: to.row + 1, col: 0 }, linewise: false };
    return { from: { ...from }, to: { row: to.row, col: Math.min(this.lines[to.row].length, to.col + 1) }, linewise: this.mode === "line" };
  }

  private *visual(k: string, count: number | undefined, register: string): Keys<void> {
    const range = this.selection;
    const { mode } = this;
    const block = mode === "block" ? { top: range.from.row, bottom: range.to.row, left: Math.min(this.anchor.col, this.col), right: Math.max(this.anchor.col, this.col) + 1 } : null;
    if (block) [block.top, block.bottom] = [Math.min(this.anchor.row, this.row), Math.max(this.anchor.row, this.row)];
    const modes: Record<string, Mode> = { v: "visual", V: "line", "\x16": "block" };
    if (Object.hasOwn(modes, k)) {
      if (mode === modes[k]) this.leaveVisual();
      else this.mode = modes[k];
      return;
    }
    if (k === "o") {
      const here = { row: this.row, col: this.col };
      this.row = this.anchor.row;
      this.col = this.anchor.col;
      this.anchor = here;
      return;
    }
    if (k === "i" || (k === "a" && !block)) {
      const object = this.object(k === "a", yield* this.next(), count ?? 1);
      if (!object) return;
      this.anchor = object.from;
      this.row = object.to.row;
      this.col = object.linewise ? 0 : object.to.col - 1;
      if (object.linewise) this.mode = "line";
      return;
    }
    if (k === ":") {
      this.leaveVisual();
      return yield* this.commandLine("'<,'>");
    }
    const target = yield* this.motion(k, count);
    if (target) return this.go(target, k);
    if (k === "g") {
      const what = yield* this.next();
      this.leaveVisual();
      if (what === "J") this.join(range.from.row, Math.max(2, range.to.row - range.from.row + 1), "");
      else if (Object.hasOwn(CASES, what)) yield* this.operate(`g${what}`, range, register);
      return;
    }
    const op = { d: "d", x: "d", [KEY.delete]: "d", X: "d", c: "c", s: "c", y: "y", Y: "y", ">": ">", "<": "<", "~": "g~", u: "gu", U: "gU", "=": "=" }[k];
    if (block) {
      if (k === "I" || k === "A" || op === "c") {
        this.leaveVisual();
        const rows = Array.from({ length: block.bottom - block.top + 1 }, (_, i) => block.top + i);
        if (op === "c") this.setLines(block.top, rows.length, ...rows.map((r) => this.lines[r].slice(0, block.left) + this.lines[r].slice(block.right)));
        const col = k === "A" ? block.right : block.left;
        this.row = block.top;
        if (k === "A") this.setLine(this.line.padEnd(col));
        this.col = Math.min(col, this.line.length);
        const old = this.line.length;
        yield* this.insert(1);
        const added = this.lines[block.top].slice(col, col + this.lines[block.top].length - old);
        if (added && this.row === block.top) for (const r of rows.slice(1)) if (this.lines[r].length >= col || k === "A") this.setLine(this.lines[r].padEnd(col).slice(0, col) + added + this.lines[r].slice(col), r);
        this.col = block.left;
        return;
      }
      if (op === "d" || op === "y" || k === "r" || op?.startsWith("g")) {
        const with_ = k === "r" ? yield* this.next() : "";
        this.leaveVisual();
        const parts = this.lines.slice(block.top, block.bottom + 1);
        if (k !== "r" && !op!.startsWith("g")) this.registers[register] = this.registers['"'] = { text: parts.map((l) => l.slice(block.left, block.right)).join("\n"), linewise: false };
        if (op !== "y")
          this.setLines(block.top, parts.length, ...parts.map((l) => {
            const middle = l.slice(block.left, block.right);
            return l.slice(0, block.left) + (op === "d" ? "" : with_ ? with_.repeat(middle.length) : CASES[op![1]](middle)) + l.slice(block.right);
          }));
        this.row = block.top;
        this.col = block.left;
        return;
      }
    }
    if (k === "J") {
      this.leaveVisual();
      this.join(range.from.row, Math.max(2, range.to.row - range.from.row + 1));
      return;
    }
    if (k === "r") {
      const c = yield* this.next();
      this.leaveVisual();
      if (!isText(c)) return;
      CASES[c] ??= (s) => s.replace(/[^\n]/g, c);
      yield* this.operate(`g${c}`, range, register);
      if (!"uU~".includes(c)) delete CASES[c];
      return;
    }
    if (k === "p" || k === "P") {
      const value = this.registers[register];
      this.leaveVisual();
      this.cutRange(range, "_");
      this.registers["\0"] = value;
      if (value) {
        const atEnd = !range.linewise && range.from.col >= this.line.length;
        this.put("\0", range.linewise ? range.from.row < this.lines.length && this.row === range.from.row : !atEnd, count ?? 1);
      }
      return;
    }
    if (op) {
      this.leaveVisual();
      const whole = k === "X" || k === "Y" ? { ...range, linewise: true } : range;
      if (">=<".includes(op)) whole.linewise = true;
      return yield* this.operate(op, whole, register);
    }
  }

  // ---- The line at the bottom ---------------------------------------------------

  private *readLine(kindOf: string, text = ""): Keys<string | null> {
    this.typing = { kind: kindOf, text, at: text.length };
    const past = this.history[kindOf === ":" ? ":" : "/"];
    let index = past.length;
    const start = { row: this.row, col: this.col, top: this.top, pattern: this.pattern };
    for (;;) {
      const k = yield* this.next();
      const t = this.typing;
      if (k === KEY.enter) break;
      if (k === KEY.escape || k === "\x03" || (k === KEY.backspace && t.text === "")) {
        this.typing = null;
        this.pattern = start.pattern;
        this.row = start.row;
        this.col = start.col;
        this.top = start.top;
        return null;
      }
      const put = (now: string, at = now.length) => (this.typing = { kind: kindOf, text: now, at });
      const paste = pasted(k);
      if (isText(k) || paste !== null) put(t.text.slice(0, t.at) + (paste ?? k).split("\n")[0] + t.text.slice(t.at), t.at + (paste ?? k).split("\n")[0].length);
      else if (k === KEY.backspace && t.at > 0) put(t.text.slice(0, t.at - 1) + t.text.slice(t.at), t.at - 1);
      else if (k === KEY.left) put(t.text, Math.max(0, t.at - 1));
      else if (k === KEY.right) put(t.text, Math.min(t.text.length, t.at + 1));
      else if (k === "\x15") put(t.text.slice(t.at), 0);
      else if (k === "\x17") put(t.text.slice(0, t.at).replace(/\S*\s*$/, "") + t.text.slice(t.at));
      else if (k === KEY.up || k === KEY.down) {
        index = Math.max(0, Math.min(past.length, index + (k === KEY.up ? -1 : 1)));
        put(past[index] ?? "");
      }
      if (kindOf !== ":") {
        // What matches so far shows while it is typed.
        this.pattern = this.typing.text;
        const found = this.pattern ? this.find(kindOf === "?", { row: start.row, col: start.col }) : null;
        this.say("");
        this.showMatches = this.pattern !== "";
        this.row = found?.row ?? start.row;
        this.col = found?.col ?? start.col;
      }
    }
    const typed = this.typing.text;
    this.typing = null;
    this.partial = "";
    this.row = start.row;
    this.col = start.col;
    if (kindOf !== ":") this.pattern = start.pattern;
    if (typed && past[past.length - 1] !== typed) past.push(typed);
    return typed;
  }

  private *commandLine(start: string): Keys<void> {
    const text = yield* this.readLine(":", start);
    if (text === null || text.trim() === "") return;
    // a|b runs both, except inside :g, which passes the rest on.
    const parts = /^\s*(?:%|[\d.,$'<>]*)(?:g|global|v|vglobal)\b[^a-z]/.test(text) ? [text] : text.split(/(?<!\\)\|/);
    for (const part of parts) {
      const confirm = this.ex(part.trim().replace(/^:+/, ""));
      if (confirm) yield* confirm;
      if (this.wrong || this.closed !== undefined) return;
    }
  }

  /** The lines an ex command is for, and what comes after them. */
  private range(text: string): { from: number; to: number; rest: string; given: boolean; zero?: boolean } | null {
    const address = (s: string): [number, string] | null => {
      const m = s.match(/^(?:(\d+)|(\.)|(\$)|'(.)|\/((?:\\.|[^/])*)\/?|(?=[+-]))/);
      if (!m) return null;
      const [whole, number, , last, mark, wanted] = m;
      let row = this.row;
      if (number) row = Number(number) - 1;
      else if (last) row = this.lines.length - 1;
      else if (mark) row = this.marks[mark]?.row ?? -1;
      else if (wanted !== undefined) {
        const regex = vimPattern(wanted, "");
        row = regex ? this.lines.findIndex((l, i) => i > this.row && regex.test(l)) : -1;
      }
      if (row === -1 && number === undefined) return null;
      let rest = s.slice(whole.length);
      for (let more; (more = rest.match(/^([+-])(\d*)/)); rest = rest.slice(more[0].length)) row += (more[1] === "+" ? 1 : -1) * Number(more[2] || 1);
      return [Math.max(0, row), rest];
    };
    if (text.startsWith("%")) return { from: 0, to: this.lines.length - 1, rest: text.slice(1).trim(), given: true };
    const first = address(text);
    if (!first) return /^['/]/.test(text) ? null : { from: this.row, to: this.row, rest: text, given: false };
    let [from, rest] = first;
    let to = from;
    if (rest.startsWith(",")) {
      const second = address(rest.slice(1));
      if (!second) return null;
      [to, rest] = second;
    }
    if (from > to) [from, to] = [to, from];
    return { from, to: Math.min(to, this.lines.length - 1), rest: rest.trim(), given: true, zero: /^0(?!\d)/.test(text) };
  }

  private write(path: string, lines = this.lines): boolean {
    if (path === "") {
      this.say("E32: No file name", true);
      return false;
    }
    const content = lines.length === 1 && lines[0] === "" ? "" : lines.join("\n") + "\n";
    const isNew = this.file.read(path) === null;
    const problem = this.file.save(path, content);
    if (problem) {
      this.say(problem, true);
      return false;
    }
    if (this.path === "") this.path = path;
    if (path === this.path && lines === this.lines) this.saved = this.lines;
    this.say(`"${path}" ${isNew ? "[New] " : ""}${this.count(content)} written`);
    return true;
  }

  private closeHelp() {
    const back = this.help!;
    this.settled = true;
    this.help = null;
    Object.assign(this, { lines: back.lines, row: back.row, col: back.col, top: back.top, path: back.path });
  }

  /** Do an ex command. `:s///c` asks, so it returns what is left to do. */
  private ex(command: string): Keys | void {
    const range = this.range(command);
    if (!range) return this.say(/^'/.test(command) ? "E20: Mark not set" : `E486: Pattern not found: ${command.slice(1)}`, true);
    const { from, to, rest, given } = range;
    /** For what goes after a line: line 0 is before the first. */
    const after = range.zero ? -1 : to;
    if (rest === "") {
      this.go({ row: to, col: indentOf(this.lines[to]).length });
      return;
    }
    const m = rest.match(/^([A-Za-z]+|[!&<>=@#])(!?)\s*([^]*)$/);
    const unknown = () => this.say(`E492: Not an editor command: ${command}`, true);
    if (!m) return unknown();
    const [, name, bang, argument] = m;
    const is = (short: string, long: string) => name.length >= short.length && long.startsWith(name);

    if (/^s$|^su(b|bs|bst|bsti|bstit|bstitu|bstitut|bstitute)?$/.test(name) || (name === "s" && argument)) return this.substitute(from, to, argument);
    if (name === "&") return this.substitute(from, to, "");
    if (is("w", "write") || is("up", "update")) {
      if (this.help) return;
      if (this.readonly && !bang) return this.say("E45: 'readonly' option is set (add ! to override)", true);
      if (argument && argument !== this.path && this.file.read(argument) !== null && !bang) return this.say("E13: File exists (add ! to override)", true);
      this.write(argument || this.path, given ? this.lines.slice(from, to + 1) : this.lines);
      return;
    }
    if (["wq", "wqa", "wqall", "x", "xa", "xit", "xall", "exit"].includes(name)) {
      if (this.help) return this.closeHelp();
      if (this.readonly && !bang && this.dirty) return this.say("E45: 'readonly' option is set (add ! to override)", true);
      if (!name.startsWith("w") && !this.dirty && this.path) this.closed = 0;
      else if (this.write(argument || this.path)) this.closed = 0;
      return;
    }
    if (is("q", "quit") || is("qa", "qall") || name === "quitall") {
      if (this.help) return this.closeHelp();
      if (this.dirty && !bang) return this.say("E37: No write since last change (add ! to override)", true);
      this.closed = 0;
      return;
    }
    if (is("cq", "cquit")) return void (this.closed = 1);
    if (is("e", "edit")) {
      if (this.dirty && !bang) return this.say("E37: No write since last change (add ! to override)", true);
      const path = argument || this.path;
      const content = this.file.read(path);
      this.path = path;
      this.lines = this.saved = (content ?? "").replace(/\n$/, "").split("\n");
      this.row = this.col = this.top = 0;
      this.undoStack = [];
      this.redoStack = [];
      this.settled = true;
      this.say(content === null ? `"${path}" [New]` : `"${path}" ${this.count(content)}`);
      return;
    }
    if (is("r", "read")) {
      const content = this.file.read(argument);
      if (content === null) return this.say(`E484: Can't open file ${argument}`, true);
      this.setLines(after + 1, 0, ...content.replace(/\n$/, "").split("\n"));
      this.row = after + 1;
      return;
    }
    if (is("d", "delete")) return this.cutRange({ from: { row: from, col: 0 }, to: { row: to, col: 0 }, linewise: true }, argument || '"');
    if (is("y", "yank")) return this.keep({ from: { row: from, col: 0 }, to: { row: to, col: 0 }, linewise: true }, argument || '"', true);
    if (is("j", "join")) return this.join(from, Math.max(2, to - from + 1));
    if (is("pu", "put")) {
      const value = this.registers[argument || '"'];
      if (!value) return;
      const added = value.text.split("\n");
      this.setLines(after + 1, 0, ...added);
      this.row = after + added.length;
      this.col = indentOf(this.line).length;
      return;
    }
    if (name === ">" || name === "<") {
      const by = (name === ">" ? 1 : -1) * (1 + (argument.match(/[<>]/g)?.length ?? 0)) * this.options.shiftwidth;
      this.setLines(from, to - from + 1, ...this.lines.slice(from, to + 1).map((l) => this.reindent(l, by, this.options.tabstop)));
      this.row = to;
      this.col = indentOf(this.line).length;
      return;
    }
    if (is("m", "move") || name === "t" || is("co", "copy")) {
      const target = argument === "0" ? -1 : this.range(argument)?.to;
      if (target === undefined) return this.say("E16: Invalid range", true);
      const block = this.lines.slice(from, to + 1);
      if (is("m", "move")) {
        if (target >= from && target < to) return this.say("E134: Cannot move a range of lines into itself", true);
        this.setLines(from, block.length);
        this.setLines(target > to ? target + 1 - block.length : target + 1, 0, ...block);
        this.row = target > to ? target : target + block.length;
      } else {
        this.setLines(target + 1, 0, ...block);
        this.row = target + block.length;
      }
      this.col = indentOf(this.line).length;
      return;
    }
    if (is("g", "global") || is("v", "vglobal")) return this.global(given ? from : 0, given ? to : this.lines.length - 1, argument, name.startsWith("v") || bang === "!");
    if (is("sor", "sort")) {
      const block = this.lines.slice(from, to + 1);
      const all = given ? block : this.lines;
      const numeric = /n/.test(argument);
      let sorted = [...all].sort((a, b) => (numeric ? Number(a.match(/-?\d+/)?.[0] ?? -Infinity) - Number(b.match(/-?\d+/)?.[0] ?? -Infinity) : a < b ? -1 : Number(a > b)));
      if (/u/.test(argument)) sorted = sorted.filter((l, i) => l !== sorted[i - 1]);
      if (bang) sorted.reverse();
      this.setLines(given ? from : 0, all.length, ...sorted);
      return;
    }
    if (is("noh", "nohlsearch")) return void (this.showMatches = false);
    if (is("se", "set")) return argument.split(/\s+/).forEach((o) => this.set(o));
    if (is("sy", "syntax")) return void (this.options.syntax = argument !== "off");
    if (/^(k|ma|mark)$/.test(name) || /^k[a-z]$/.test(name)) return void (this.marks[name.length === 2 && name[0] === "k" ? name[1] : argument] = { row: to, col: 0 });
    if (is("norm", "normal")) {
      for (let r = from; r <= to; r++) {
        if (given) [this.row, this.col] = [r, 0];
        this.normal(argument);
      }
      return;
    }
    if (is("u", "undo")) return this.undo(this.undoStack, this.redoStack, "oldest");
    if (is("red", "redo")) return this.undo(this.redoStack, this.undoStack, "newest");
    if (is("reg", "registers") || is("di", "display")) return this.say(Object.entries(this.registers).filter(([n]) => n !== "\0").map(([n, r]) => `"${n} ${r.text.split("\n")[0].slice(0, 20)}`).join("  ") || "--- Registers ---");
    if (is("h", "help")) {
      if (this.help) return;
      this.settled = true;
      this.help = { lines: this.lines, row: this.row, col: this.col, top: this.top, path: this.path };
      Object.assign(this, { lines: HELP.split("\n"), row: 0, col: 0, top: 0, path: "help.txt" });
      return;
    }
    if (is("f", "file")) {
      if (argument) this.path = argument;
      return this.say(`"${this.path || "[No Name]"}" ${this.lines.length} lines`);
    }
    if (name === "!") return this.say("E145: Shell commands are not simulated here: press Ctrl+Z to go to the shell, and type fg to come back", true);
    unknown();
  }

  /** Type these keys in normal mode, as one change. */
  private normal(keys: string) {
    const undo = this.undoStack.length;
    const { taken } = this;
    const loop = this.main();
    loop.next();
    for (const k of [...keys, KEY.escape]) loop.next(k);
    this.undoStack.length = Math.min(undo, this.undoStack.length);
    this.taken = taken;
  }

  private lastSubstitution = { pattern: "", with: "", flags: "" };

  private substitute(from: number, to: number, argument: string): Keys | void {
    let { pattern, with: replacement, flags } = this.lastSubstitution;
    if (argument) {
      const d = argument[0];
      const parts: string[] = [""];
      for (let i = 1; i < argument.length; i++) {
        if (argument[i] === "\\" && argument[i + 1] === d) parts[parts.length - 1] += argument[++i];
        else if (argument[i] === "\\") parts[parts.length - 1] += argument[i] + (argument[++i] ?? "");
        else if (argument[i] === d && parts.length < 3) parts.push("");
        else parts[parts.length - 1] += argument[i];
      }
      [pattern, replacement = "", flags = ""] = parts;
      pattern ||= this.pattern;
    }
    this.lastSubstitution = { pattern, with: replacement, flags };
    const regex = vimPattern(pattern, flags.includes("g") ? "g" : "", flags.includes("i") || this.options.ignorecase);
    if (!regex || !pattern) return this.say(pattern ? `E486: Pattern not found: ${pattern}` : "E35: No previous regular expression", true);
    this.pattern = pattern;
    this.showMatches = true;
    const fillIn = (found: string[]) => replacement.replace(/\\([0-9])|\\r|\\n|\\t|\\&|\\(.)|&/g, (all, group, other) => (group !== undefined ? found[Number(group)] ?? "" : all === "\\r" || all === "\\n" ? "\n" : all === "\\t" ? "\t" : all === "&" ? found[0] : other ?? "&"));
    if (flags.includes("c")) return this.confirmEach(from, to, regex, fillIn);

    let count = 0;
    let changed = 0;
    let last = from;
    const next = this.lines.flatMap((line, row) => {
      if (row < from || row > to) return [line];
      let here = 0;
      const now = line.replace(regex, (...found) => {
        here++;
        return fillIn(found.slice(0, found.findIndex((f) => typeof f === "number")));
      });
      if (here === 0) return [line];
      count += here;
      changed++;
      last = row;
      return now.split("\n");
    });
    if (count === 0) return flags.includes("e") ? undefined : this.say(`E486: Pattern not found: ${pattern}`, true);
    if (flags.includes("n")) return this.say(`${count} match${count > 1 ? "es" : ""} on ${changed} line${changed > 1 ? "s" : ""}`);
    this.row = last + next.length - this.lines.length;
    this.lines = next;
    this.col = indentOf(this.line).length;
    if (changed > 2) this.say(`${count} substitutions on ${changed} lines`);
  }

  private *confirmEach(from: number, to: number, regex: RegExp, fillIn: (found: string[]) => string): Keys<void> {
    let count = 0;
    let all = false;
    const sticky = new RegExp(regex.source, [...new Set([...regex.flags, "g"])].join(""));
    for (let row = from; row <= Math.min(to, this.lines.length - 1); row++) {
      let at = 0;
      for (;;) {
        sticky.lastIndex = at;
        const found = sticky.exec(this.lines[row]);
        if (!found) break;
        this.row = row;
        this.col = found.index;
        let answer = "y";
        if (!all) {
          this.say(`replace with ${this.lastSubstitution.with} (y/n/a/q/l)?`);
          do answer = yield* this.next();
          while (!"ynaql\x1b".includes(answer));
        }
        this.say("");
        if (answer === "q" || answer === KEY.escape) return;
        if (answer === "a") all = true;
        const now = answer === "n" ? found[0] : fillIn([...found]);
        if (answer !== "n") {
          count++;
          this.setLine(this.lines[row].slice(0, found.index) + now + this.lines[row].slice(found.index + found[0].length), row);
        }
        at = found.index + Math.max(now.length, 1);
        if (answer === "l") return;
        if (!regex.global) break;
      }
    }
    this.col = indentOf(this.line).length;
    if (count > 2) this.say(`${count} substitutions`);
  }

  private global(from: number, to: number, argument: string, invert: boolean) {
    const m = argument.match(/^(.)((?:\\.|(?!\1)[^])*)(?:\1([^]*))?$/);
    const regex = m && vimPattern(m[2] || this.pattern, "");
    if (!m || !regex) return this.say("E35: No previous regular expression", true);
    const command = m[3] || "p";
    const rows = this.lines.map((_, i) => i).filter((i) => i >= from && i <= to && regex.test(this.lines[i]) !== invert);
    if (rows.length === 0) return this.say(`E486: Pattern not found: ${m[2]}`, true);
    let moved = 0;
    for (const r of rows) {
      const total = this.lines.length;
      this.row = r + moved;
      this.ex(command);
      moved += this.lines.length - total;
    }
    this.say(moved < -2 ? `${-moved} fewer lines` : "");
  }

  private set(option: string) {
    if (!option) return;
    const names: Record<string, keyof Vim["options"]> = { nu: "number", rnu: "relative", relativenumber: "relative", hls: "hlsearch", ic: "ignorecase", scs: "smartcase", et: "expandtab", sw: "shiftwidth", ts: "tabstop", sts: "shiftwidth", softtabstop: "shiftwidth", ai: "autoindent" };
    const m = option.match(/^(no|inv)?([a-z]+)([!?]?)(?:[=:](\d+))?$/);
    let off = m?.[1];
    let name = m?.[2] ?? option;
    // "nowrap" is no + wrap, but "number" is not no + anything.
    if (m && !off && name.startsWith("no") && !(name in this.options) && !(name in names)) [off, name] = ["no", name.slice(2)];
    const key = (Object.hasOwn(names, name) ? names[name] : name) as keyof Vim["options"];
    if (["paste", "incsearch", "is", "ruler", "ru", "showcmd", "sc", "mouse", "nocompatible", "compatible", "cp", "cursorline", "cul", "list", "background", "bg", "encoding", "smartindent", "si", "tw", "textwidth"].includes(name)) return;
    if (!Object.hasOwn(this.options, key)) return this.say(`E518: Unknown option: ${option}`, true);
    const options = this.options as Record<string, boolean | number>;
    if (m?.[3] === "?") return this.say(typeof options[key] === "number" ? `  ${key}=${options[key]}` : `${options[key] ? "  " : "no"}${key}`);
    if (typeof options[key] === "number") {
      if (m?.[4]) options[key] = Math.max(1, Number(m[4]));
      else this.say(`  ${key}=${options[key]}`);
    } else options[key] = m?.[3] === "!" || off === "inv" ? !options[key] : !off;
  }

  // ---- Drawing ------------------------------------------------------------------

  frame(rows: number, columns: number): Frame {
    this.size = { rows, columns };
    const { number, relative, wrap, tabstop } = this.options;
    const gutter = number || relative ? Math.max(4, String(this.lines.length).length + 1) : 0;
    const height = rows - 1;
    const shape = { columns, gutter, wrap, tab: tabstop };

    // Keep the cursor on the screen, scrolling as little as possible.
    this.top = Math.max(0, Math.min(this.top, this.lines.length - 1));
    if (this.row < this.top) this.top = this.top - this.row > height ? Math.max(0, this.row - Math.floor(height / 2)) : this.row;
    let used = 0;
    let first = this.row;
    for (let r = this.row; r >= 0 && r >= this.top; r--) {
      used += heightOf(this.lines[r], shape);
      if (used > height && r !== this.row) break;
      first = r;
    }
    if (first > this.top) this.top = this.row - this.top > height * 2 ? Math.max(first, Math.min(this.row - Math.floor(height / 2), this.lines.length - height)) : first;

    const language = this.options.syntax ? (this.help ? undefined : languageOf(this.path, this.lines[0])) : undefined;
    const regex = this.showMatches && this.options.hlsearch ? this.regex() : null;
    const range = ["visual", "line", "block"].includes(this.mode) ? this.selection : null;
    const [left, right] = [Math.min(this.anchor.col, this.col), Math.max(this.anchor.col, this.col)];
    const marked = (row: number, col: number): boolean => {
      if (!range) return false;
      if (this.mode === "block") return row >= Math.min(this.anchor.row, this.row) && row <= Math.max(this.anchor.row, this.row) && col >= left && col <= right && col < this.lines[row].length;
      if (row < range.from.row || row > range.to.row) return false;
      if (range.linewise) return true;
      return (row > range.from.row || col >= range.from.col) && (row < range.to.row || col < range.to.col || (col === 0 && this.lines[row] === ""));
    };
    const { rows: drawn, last, where } = drawText({
      lines: this.lines,
      top: this.top,
      rows: height,
      ...shape,
      left: Math.max(0, this.col - (columns - gutter) + 8),
      marked,
      colours: (row) => {
        const colours = coloursOf(this.lines[row], language);
        if (regex) for (const m of this.lines[row].matchAll(regex)) colours.fill("\x1b[30;43m", m.index!, m.index! + m[0].length);
        return colours;
      },
    });
    if (relative)
      for (let r = this.top; r < last; r++) {
        const [y] = where({ row: r, col: 0 });
        // eslint-disable-next-line no-control-regex
        drawn[y] = drawn[y].replace(/^\x1b\[33m *\d+ /, `${STYLE.yellow}${r === this.row && number ? String(r + 1).padEnd(gutter - 1) : String(Math.abs(r - this.row)).padStart(gutter - 1)} `);
      }
    while (drawn.length < height) drawn.push(last < this.lines.length ? `${STYLE.blue}@${STYLE.reset}` : `${STYLE.blue}~${STYLE.reset}`);
    if (this.intro) this.drawIntro(drawn, columns);

    const place = this.lines.length <= height && this.top === 0 ? "All" : this.top === 0 ? "Top" : last >= this.lines.length ? "Bot" : `${Math.round((this.top / Math.max(1, this.lines.length - height)) * 100)}%`;
    const ruler = `${this.row + 1},${this.lines[this.row] === "" ? "0-1" : this.col + 1}`.padEnd(14) + place;
    const names: Partial<Record<Mode, string>> = { insert: "-- INSERT --", replace: "-- REPLACE --", visual: "-- VISUAL --", line: "-- VISUAL LINE --", block: "-- VISUAL BLOCK --" };
    const mode = names[this.mode];
    const status = this.message ? (this.wrong ? `\x1b[97;41m${this.message}${STYLE.reset}` : this.message) : mode ? `${STYLE.bold}${mode}${STYLE.reset}` : "";
    const recording = this.recording ? `${mode ?? ""}recording @${this.recording.name}` : "";
    if (this.typing) {
      const { kind: k, text, at } = this.typing;
      const from = Math.max(0, at + 2 - columns);
      return { lines: [...drawn, cut(k + text, columns, from)], cursor: [height, at + 1 - from], raw: true };
    }
    const room = Math.max(0, columns - 30);
    const bottom = columns < 50 || (this.message && lengthOf(status) > room) ? cut(status || recording || ruler, columns) : fill(this.message ? status : recording || status, room) + this.partial.slice(-10).padEnd(11) + ruler;
    return { lines: [...drawn, bottom], cursor: where({ row: this.row, col: this.col }), raw: true };
  }

  private drawIntro(rows: string[], columns: number) {
    const text = ["VIM - Vi IMproved", "", "version 9.1", "", "type  :q<Enter>               to exit         ", "type  :help<Enter>            for on-line help", "type  i                       to start typing "];
    const from = Math.max(1, Math.floor((rows.length - text.length) / 3));
    text.forEach((t, i) => {
      if (from + i < rows.length && t) rows[from + i] = `${STYLE.blue}~${STYLE.reset}` + " ".repeat(Math.max(0, Math.floor((columns - t.length) / 2) - 1)) + t;
    });
  }
}
