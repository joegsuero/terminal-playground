/** nano: type to write, and the keys are at the bottom of the screen. */
import { cut, fill, Frame, isText, KEY, pasted, STYLE } from "./frame";
import { coloursOf, languageOf } from "./highlight";
import { columnsOf, drawText, Position } from "./text";
import type { VimFile } from "./vim";

type Keys<T = void> = Generator<undefined, T, string>;
type Shortcut = [keys: string, what: string];

const MAIN: Shortcut[] = [
  ["^G", "Help"], ["^X", "Exit"],
  ["^O", "Write Out"], ["^R", "Read File"],
  ["^W", "Where Is"], ["^\\", "Replace"],
  ["^K", "Cut"], ["^U", "Paste"],
  ["^C", "Location"], ["^/", "Go To Line"],
  ["M-U", "Undo"], ["M-E", "Redo"],
  ["M-A", "Set Mark"], ["M-6", "Copy"],
];
const HELP = `Main nano help text

 The nano editor is easy to use: type to write, and move with the arrows.
 The two lines at the bottom show the most used keys. ^X means Ctrl and X;
 M-U means Alt and U (Esc and then U works too).

 ^G          this help
 ^X          leave nano; it asks before it drops your changes
 ^O          write the file to disk ("write Out")
 ^R          insert another file here
 ^W          search; M-W repeats the search
 ^\\          search and replace
 ^K          cut the line, or what is marked
 M-6         copy the line, or what is marked
 ^U          paste what was cut or copied
 M-A         start or end a mark, to select with the arrows
 M-U  M-E    undo, redo
 ^C          show where the cursor is
 ^/          go to a line
 ^A  ^E      start and end of the line
 ^Y  ^V      a page up and down
 M-\\  M-/    first and last line
 ^D          delete the character under the cursor
 M-N         show or hide line numbers
 M-3         comment or uncomment the line
 M-A ... M-} indent what is marked (M-{ undoes it)`;

const WORD = /[\p{L}\p{N}_]/u;

export class Nano {
  lines: string[];
  row = 0;
  col = 0;
  closed?: number;

  private saved: string[];
  private message: string;
  private want = 0;
  private top = 0;
  private numbers = false;
  private mark: Position | null = null;
  private undoStack: { lines: string[]; row: number; col: number; kind: string }[] = [];
  private redoStack: { lines: string[]; row: number; col: number; kind: string }[] = [];
  private cutText: string[] | null = null;
  /** The key before was ^K too: what it cuts is added. */
  private cutting = false;
  private query = "";
  private prompt: { label: string; text: string; at: number; keys: Shortcut[] } | null = null;
  private help: { top: number } | null = null;
  private found: { row: number; col: number; length: number } | null = null;
  private pageRows = 18;
  private language: string | undefined;
  private readonly loop: Keys;

  constructor(
    private path: string,
    content: string | null,
    private readonly file: VimFile,
    private readonly readonly = false,
    line?: number
  ) {
    // As in nano, there is always an empty line at the end to go on from.
    this.lines = content ? content.replace(/\n$/, "").concat("\n").split("\n") : [""];
    this.saved = this.lines;
    this.language = languageOf(path, this.lines[0]);
    const count = this.lines.length - 1;
    this.message = path === "" ? "" : content === null ? "[ New File ]" : readonly ? `[ File '${path}' is unwritable ]` : `[ Read ${count} line${count === 1 ? "" : "s"} ]`;
    if (line !== undefined) this.row = Math.min(this.lines.length, Math.max(1, line)) - 1;
    this.loop = this.main();
    this.loop.next();
  }

  get dirty(): boolean {
    return this.lines !== this.saved && this.lines.join("\n") !== this.saved.join("\n");
  }

  key(key: string): void {
    if (this.closed === undefined) this.loop.next(key);
  }

  private get line(): string {
    return this.lines[this.row];
  }

  private *main(): Keys {
    for (;;) {
      let k = yield;
      // Esc and then a key is the same as Alt and that key.
      if (k === KEY.escape) k = `\x1b${yield}`;
      this.message = "";
      this.found = null;
      const wasCutting = this.cutting;
      this.cutting = false;
      yield* this.command(k, wasCutting);
      if (this.closed !== undefined) return;
    }
  }

  /** Change the text. Letters typed in a row are undone together. */
  private change(lines: string[], row: number, col: number, kind: string) {
    const last = this.undoStack[this.undoStack.length - 1];
    if (kind !== "type" || last?.kind !== "type" || last.row !== this.row) this.undoStack.push({ lines: this.lines, row: this.row, col: this.col, kind });
    this.redoStack = [];
    this.lines = lines[lines.length - 1] === "" ? lines : [...lines, ""];
    this.row = row;
    this.col = this.want = col;
  }

  private splice(from: Position, to: Position, text: string, kind = "edit") {
    const parts = (this.lines[from.row].slice(0, from.col) + text + this.lines[to.row].slice(to.col)).split("\n");
    const added = text.split("\n");
    this.change([...this.lines.slice(0, from.row), ...parts, ...this.lines.slice(to.row + 1)], from.row + added.length - 1, added.length === 1 ? from.col + text.length : added[added.length - 1].length, kind);
  }

  private step(from: { lines: string[]; row: number; col: number; kind: string }[], to: typeof from, word: string) {
    const last = from.pop();
    if (!last) {
      this.message = `[ Nothing to ${word.toLowerCase()} ]`;
      return;
    }
    to.push({ lines: this.lines, row: this.row, col: this.col, kind: last.kind });
    Object.assign(this, { lines: last.lines, row: last.row, col: last.col, want: last.col });
    this.message = `[ ${word === "Undo" ? "Undid" : "Redid"} ${last.kind === "type" ? "addition" : "change"} ]`;
  }

  private get marked(): [Position, Position] | null {
    if (!this.mark) return null;
    const here = { row: this.row, col: this.col };
    return this.mark.row < here.row || (this.mark.row === here.row && this.mark.col <= here.col) ? [this.mark, here] : [here, this.mark];
  }

  private *command(k: string, wasCutting: boolean): Keys {
    const here = { row: this.row, col: this.col };
    const { line } = this;
    const lastRow = this.lines.length - 1;
    const text = pasted(k);
    if (text !== null) return this.splice(here, here, text);
    if (isText(k)) return this.splice(here, here, k, "type");
    const vertical = (row: number) => {
      this.row = Math.max(0, Math.min(lastRow, row));
      this.col = Math.min(this.want, this.line.length);
    };
    const to = (row: number, col: number) => {
      this.row = row;
      this.col = this.want = col;
    };
    switch (k) {
      case KEY.up:
      case "\x10":
        return vertical(this.row - 1);
      case KEY.down:
      case "\x0e":
        return vertical(this.row + 1);
      case KEY.left:
      case "\x02":
        return this.col > 0 ? to(this.row, this.col - 1) : this.row > 0 ? to(this.row - 1, this.lines[this.row - 1].length) : undefined;
      case KEY.right:
      case "\x06":
        return this.col < line.length ? to(this.row, this.col + 1) : this.row < lastRow ? to(this.row + 1, 0) : undefined;
      case KEY.home:
      case "\x01":
        return to(this.row, 0);
      case KEY.end:
      case "\x05":
        return to(this.row, line.length);
      case KEY.pageUp:
      case "\x19":
        this.top = Math.max(0, this.top - this.pageRows + 2);
        return vertical(this.row - this.pageRows + 2);
      case KEY.pageDown:
      case "\x16":
        this.top = Math.min(lastRow, this.top + this.pageRows - 2);
        return vertical(this.row + this.pageRows - 2);
      case "\x1b\\":
      case "\x1b[1;5H":
        return to(0, 0);
      case "\x1b/":
      case "\x1b[1;5F":
        return to(lastRow, this.lines[lastRow].length);
      case "\x1b[1;5C":
      case "\x1b ": {
        const next = line.slice(this.col).match(/^[\p{L}\p{N}_]*[^\p{L}\p{N}_]*/u)![0].length;
        return this.col < line.length ? to(this.row, this.col + next) : to(Math.min(lastRow, this.row + 1), 0);
      }
      case "\x1b[1;5D": {
        let at = this.col;
        while (at > 0 && !WORD.test(line[at - 1])) at--;
        while (at > 0 && WORD.test(line[at - 1])) at--;
        return this.col > 0 ? to(this.row, at) : to(Math.max(0, this.row - 1), this.lines[Math.max(0, this.row - 1)].length);
      }
      case KEY.enter:
        return this.splice(here, here, "\n");
      case "\t":
        return this.splice(here, here, "\t", "type");
      case KEY.backspace:
        if (this.mark) return this.cutMarked();
        if (this.col > 0) return this.splice({ row: this.row, col: this.col - 1 }, here, "");
        if (this.row > 0) return this.splice({ row: this.row - 1, col: this.lines[this.row - 1].length }, here, "");
        return;
      case KEY.delete:
      case "\x04":
        if (this.col < line.length) this.splice(here, { row: this.row, col: this.col + 1 }, "");
        else if (this.row < lastRow) this.splice(here, { row: this.row + 1, col: 0 }, "");
        return;
      case "\x0b": {
        if (this.mark) return this.cutMarked();
        if (this.row === lastRow && line === "") return;
        this.cutText = [...(wasCutting && this.cutText ? this.cutText.slice(0, -1) : []), line, ""];
        this.cutting = true;
        return this.change(this.lines.filter((_, i) => i !== this.row), this.row, 0, "cut");
      }
      case "\x1b6": {
        const range = this.marked;
        this.cutText = range ? this.between(range) : [line, ""];
        this.mark = null;
        if (!range) vertical(this.row + 1);
        return;
      }
      case "\x15":
        if (this.cutText) this.splice(here, here, this.cutText.join("\n"));
        else this.message = "[ Cutbuffer is empty ]";
        return;
      case "\x1bu":
        return this.step(this.undoStack, this.redoStack, "Undo");
      case "\x1be":
        return this.step(this.redoStack, this.undoStack, "Redo");
      case "\x1ba":
      case "\x1e":
        this.mark = this.mark ? null : here;
        this.message = this.mark ? "[ Mark Set ]" : "[ Mark Unset ]";
        return;
      case "\x1bn":
      case "\x1b#":
        this.numbers = !this.numbers;
        return;
      case "\x1b3": {
        const mark = this.language === "js" ? "//" : "#";
        const now = line.startsWith(mark) ? line.slice(mark.length) : mark + line;
        return this.change(this.lines.map((l, i) => (i === this.row ? now : l)), this.row, Math.max(0, this.col + now.length - line.length), "edit");
      }
      case "\x1b}":
      case "\x1b{": {
        const [a, b] = this.marked ?? [here, here];
        const next = this.lines.map((l, i) => (i < a.row || i > b.row || (i === b.row && b.col === 0 && b.row > a.row) || l === "" ? l : k === "\x1b}" ? `\t${l}` : l.replace(/^(\t| {1,8})/, "")));
        return this.change(next, this.row, Math.min(this.col, next[this.row].length), "edit");
      }
      case "\x03": {
        const before = this.lines.slice(0, this.row).reduce((n, l) => n + l.length + 1, 0) + this.col;
        const total = this.lines.reduce((n, l) => n + l.length + 1, 0);
        const part = (a: number, b: number) => `${a}/${b} (${Math.round((a / Math.max(1, b)) * 100)}%)`;
        this.message = `[ line ${part(this.row + 1, this.lines.length)}, col ${part(this.col + 1, line.length + 1)}, char ${part(before, total)} ]`;
        return;
      }
      case "\x07":
        return yield* this.showHelp();
      case "\x1f":
      case "\x1bg": {
        const answer = yield* this.ask("Enter line number, column number: ", "", [["^C", "Cancel"]]);
        const m = answer?.match(/^\s*(\d+)(?:\s*,\s*(\d+))?/);
        if (m) to(Math.min(lastRow, Math.max(1, Number(m[1])) - 1), Math.max(0, Number(m[2] ?? 1) - 1));
        else if (answer !== null) this.message = "[ Invalid line or column number ]";
        this.col = Math.min(this.col, this.line.length);
        return;
      }
      case "\x17": {
        const answer = yield* this.ask(`Search${this.query ? ` [${this.query}]` : ""}: `, "", [["^C", "Cancel"]]);
        if (answer === null) return;
        if (answer) this.query = answer;
        this.search();
        return;
      }
      case "\x1bw":
        this.search();
        return;
      case "\x1c":
      case "\x1br":
        return yield* this.replace();
      case "\x12": {
        const name = yield* this.ask("File to insert [from ./]: ", "", [["^C", "Cancel"]]);
        if (!name) return;
        const content = this.file.read(name);
        if (content === null) this.message = `[ File "${name}" not found ]`;
        else {
          this.splice(here, here, content);
          this.message = `[ Inserted ${content.replace(/\n$/, "").split("\n").length} lines ]`;
        }
        return;
      }
      case "\x0f":
      case "\x13":
        yield* this.write(k === "\x13" && this.path !== "");
        return;
      case "\x18": {
        if (!this.dirty) return void (this.closed = 0);
        const answer = yield* this.choose("Save modified buffer? ", [[" Y", "Yes"], [" N", "No"], ["", ""], ["^C", "Cancel"]], "yn");
        if (answer === "n" || (answer === "y" && (yield* this.write(false)))) this.closed = 0;
        else if (answer === null) this.message = "[ Cancelled ]";
        return;
      }
    }
    this.message = k.length === 2 && k[0] === "\x1b" && isText(k[1]) ? `[ Unbound key: M-${k[1].toUpperCase()} ]` : "[ Unbound key ]";
  }

  private between([a, b]: [Position, Position]): string[] {
    return a.row === b.row ? [this.lines[a.row].slice(a.col, b.col)] : [this.lines[a.row].slice(a.col), ...this.lines.slice(a.row + 1, b.row), this.lines[b.row].slice(0, b.col)];
  }

  private cutMarked() {
    const range = this.marked!;
    this.cutText = this.between(range);
    this.mark = null;
    this.splice(range[0], range[1], "");
  }

  private search(from: Position = { row: this.row, col: this.col }): boolean {
    if (!this.query) {
      this.message = "[ No current search pattern ]";
      return false;
    }
    const wanted = this.query.toLowerCase();
    const total = this.lines.length;
    for (let i = 0; i <= total; i++) {
      const row = (from.row + i) % total;
      const at = this.lines[row].toLowerCase().indexOf(wanted, i === 0 ? from.col + 1 : 0);
      if (at === -1 || (i === total && at > from.col)) continue;
      if (row < from.row || i === total) this.message = i === total && at === from.col ? "[ This is the only occurrence ]" : "[ Search Wrapped ]";
      this.row = row;
      this.col = this.want = at;
      this.found = { row, col: at, length: this.query.length };
      return true;
    }
    this.message = `[ "${this.query}" not found ]`;
    return false;
  }

  private *replace(): Keys {
    const what = yield* this.ask(`Search (to replace)${this.query ? ` [${this.query}]` : ""}: `, "", [["^C", "Cancel"]]);
    if (what === null || !(what || this.query)) return;
    this.query = what || this.query;
    const by = yield* this.ask("Replace with: ", "", [["^C", "Cancel"]]);
    if (by === null) return;
    let count = 0;
    let all = false;
    let at: Position = { row: this.row, col: this.col - 1 };
    for (;;) {
      if (!this.search(at) || this.row < at.row || (this.row === at.row && this.col < at.col)) break;
      const found = { row: this.row, col: this.col };
      const answer = all ? "y" : yield* this.choose("Replace this instance? ", [[" Y", "Yes"], [" A", "All"], [" N", "No"], ["^C", "Cancel"]], "yan");
      if (answer === null) break;
      if (answer === "a") all = true;
      if (answer !== "n") {
        this.splice(found, { row: found.row, col: found.col + this.query.length }, by);
        count++;
        at = { row: found.row, col: found.col + by.length - 1 };
      } else at = found;
    }
    this.found = null;
    this.message = count > 0 ? `[ Replaced ${count} occurrence${count === 1 ? "" : "s"} ]` : this.message;
  }

  private *write(asIs: boolean): Keys<boolean> {
    const name = asIs ? this.path : yield* this.ask("File Name to Write: ", this.path, [["^G", "Help"], ["^C", "Cancel"]]);
    if (name === null || name === "") {
      this.message = "[ Cancelled ]";
      return false;
    }
    if (name !== this.path && this.file.read(name) !== null) {
      const over = yield* this.choose(`File "${name}" exists; OVERWRITE? `, [[" Y", "Yes"], [" N", "No"], ["", ""], ["^C", "Cancel"]], "yn");
      if (over !== "y") return false;
    }
    const lines = this.lines.length > 1 && this.lines[this.lines.length - 1] === "" ? this.lines.slice(0, -1) : this.lines;
    const content = lines.length === 1 && lines[0] === "" ? "" : lines.join("\n") + "\n";
    const problem = this.file.save(name, content);
    if (problem) {
      this.message = `[ Error writing ${name}: ${problem.replace(/^.*: /, "")} ]`;
      return false;
    }
    this.path = name;
    this.saved = this.lines;
    this.message = `[ Wrote ${content === "" ? 0 : lines.length} line${lines.length === 1 && content ? "" : "s"} ]`;
    return true;
  }

  /** A line at the bottom. Null when it is cancelled. */
  private *ask(label: string, text: string, keys: Shortcut[]): Keys<string | null> {
    this.prompt = { label, text, at: text.length, keys };
    const put = (now: string, at: number) => (this.prompt = { label, text: now, at, keys });
    for (;;) {
      const k = yield;
      const { text: t, at } = this.prompt;
      const paste = pasted(k)?.split("\n")[0];
      if (k === "\x03" || k === KEY.escape) {
        this.prompt = null;
        this.message = "[ Cancelled ]";
        return null;
      }
      if (k === KEY.enter) {
        this.prompt = null;
        return t;
      }
      if (isText(k) || paste !== undefined) put(t.slice(0, at) + (paste ?? k) + t.slice(at), at + (paste ?? k).length);
      else if (k === KEY.backspace && at > 0) put(t.slice(0, at - 1) + t.slice(at), at - 1);
      else if (k === KEY.delete || k === "\x04") put(t.slice(0, at) + t.slice(at + 1), at);
      else if (k === KEY.left) put(t, Math.max(0, at - 1));
      else if (k === KEY.right) put(t, Math.min(t.length, at + 1));
      else if (k === KEY.home || k === "\x01") put(t, 0);
      else if (k === KEY.end || k === "\x05") put(t, t.length);
      else if (k === "\x15" || k === "\x0b") put("", 0);
    }
  }

  private *choose(label: string, keys: Shortcut[], letters: string): Keys<string | null> {
    this.prompt = { label, text: "", at: 0, keys };
    for (;;) {
      const k = (yield).toLowerCase();
      if (k !== "\x03" && !letters.includes(k)) continue;
      this.prompt = null;
      return k === "\x03" ? null : k;
    }
  }

  private *showHelp(): Keys {
    this.help = { top: 0 };
    for (;;) {
      const k = yield;
      const last = Math.max(0, HELP.split("\n").length - this.pageRows);
      if (["\x18", "q", KEY.escape, "\x07"].includes(k)) break;
      if (k === KEY.down) this.help.top = Math.min(last, this.help.top + 1);
      if (k === KEY.up) this.help.top = Math.max(0, this.help.top - 1);
      if (k === KEY.pageDown || k === " " || k === "\x16") this.help.top = Math.min(last, this.help.top + this.pageRows);
      if (k === KEY.pageUp || k === "\x19") this.help.top = Math.max(0, this.help.top - this.pageRows);
    }
    this.help = null;
  }

  // ---- Drawing ------------------------------------------------------------------

  /** The keys, in two rows: each pair one above the other. */
  private shortcuts(keys: Shortcut[], columns: number): [string, string] {
    const pairs = Math.max(1, Math.min(Math.ceil(keys.length / 2), Math.floor(columns / 13)));
    const width = Math.floor(columns / pairs);
    const row = (offset: number) =>
      Array.from({ length: pairs }, (_, i) => keys[i * 2 + offset])
        .map((k) => (k ? fill(`${STYLE.reverse}${k[0]}${STYLE.reset} ${k[1]}`, width) : " ".repeat(width)))
        .join("");
    return [row(0), row(1)];
  }

  frame(rows: number, columns: number): Frame {
    const height = Math.max(1, rows - 4);
    this.pageRows = height;
    if (this.row < this.top) this.top = this.row < this.top - 1 ? Math.max(0, this.row - Math.floor(height / 2)) : this.row;
    if (this.row >= this.top + height) this.top = this.row > this.top + height ? Math.max(0, this.row - Math.floor(height / 2)) : this.row - height + 1;
    const gutter = this.numbers ? String(this.lines.length).length + 2 : 0;

    const name = this.help ? "" : this.path || "New Buffer";
    const left = this.help ? "  Main nano help text" : "  GNU nano 7.2";
    const right = this.dirty ? "Modified  " : this.readonly ? "View  " : "";
    const middle = Math.max(left.length + 2, Math.floor((columns - name.length) / 2));
    const title = STYLE.reverse + fill(fill(left.padEnd(middle) + name, columns - right.length) + right, columns) + STYLE.reset;

    const x = columnsOf(this.line, 8)[this.col];
    // As in nano: only the line with the cursor moves to the side.
    const shift = x < columns - gutter - 1 ? 0 : x - ((x - (columns - gutter - 8)) % Math.max(1, columns - gutter - 16)) - 8;
    const range = this.marked;
    const inMark = (row: number, col: number) => range !== null && (row > range[0].row || (row === range[0].row && col >= range[0].col)) && (row < range[1].row || (row === range[1].row && col < range[1].col));
    const body: string[] = [];
    let cursor: [number, number] = [0, 0];
    if (this.help) body.push(...HELP.split("\n").slice(1 + this.help.top, 1 + this.help.top + height));
    else
      for (let r = this.top; r < Math.min(this.lines.length, this.top + height); r++) {
        const here = r === this.row;
        const { rows: drawn, where } = drawText({
          lines: this.lines,
          top: r,
          rows: 1,
          columns,
          gutter: 0,
          wrap: false,
          left: here ? shift : 0,
          tab: 8,
          marked: inMark,
          colours: (row) => {
            const colours = coloursOf(this.lines[row], this.language);
            if (this.found?.row === row) colours.fill("\x1b[30;43m", this.found.col, this.found.col + this.found.length);
            return colours;
          },
        });
        const long = columnsOf(this.lines[r], 8)[this.lines[r].length] - (here ? shift : 0) > columns - gutter;
        const text = cut(drawn[0], columns - gutter - (long ? 1 : 0)) + (long ? `${STYLE.reset}${STYLE.reverse}>${STYLE.reset}` : "");
        body.push((gutter ? `${STYLE.reverse}${String(r + 1).padStart(gutter - 1)}${STYLE.reset} ` : "") + text);
        if (here) cursor = [r - this.top + 1, Math.min(columns - 1, where({ row: r, col: this.col })[1] + gutter)];
      }
    while (body.length < height) body.push("");

    const [one, two] = this.shortcuts(this.help ? [["^X", "Close"], ["", ""], ["^Y", "Prev Page"], ["^V", "Next Page"]] : this.prompt?.keys ?? MAIN, columns);
    let status = "";
    if (this.prompt) {
      const { label, text, at } = this.prompt;
      const from = Math.max(0, label.length + at + 1 - columns);
      status = STYLE.reverse + fill(cut(label + text, columns, from), columns) + STYLE.reset;
      cursor = [height + 1, label.length + at - from];
    } else if (this.message) {
      const m = cut(this.message, columns);
      status = " ".repeat(Math.floor((columns - m.length) / 2)) + STYLE.reverse + m + STYLE.reset;
    }
    return { lines: [title, ...body, status, one, two].slice(0, rows), cursor: this.help ? undefined : cursor, raw: true };
  }
}
