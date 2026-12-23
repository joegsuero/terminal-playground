/**
 * A readline-style line editor that drives one xterm terminal against any
 * ReplSession (Linux or Docker). xterm only renders and emits raw key data, so
 * all line editing (cursor movement, kill/yank, history, completion, reverse
 * search) lives here.
 */
import type { Terminal } from "@xterm/xterm";
import type { PaneSize, ReplSession, LiveRun, LiveStep, Question } from "./repl";
import { lineToAnsi, wrapWords } from "./ansi";
import { Frame, splitKeys, widthOf } from "./screen/frame";
import type { TerminalLine } from "@/types/types";

const CTRL_C = String.fromCharCode(3);
const CTRL_Z = String.fromCharCode(26);

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** Where a word starts and ends for Alt+B, Alt+F and friends: letters and digits. */
const WORD = /[\p{L}\p{N}]/u;
/** How many options a completion lists without asking. */
const MANY_OPTIONS = 100;
/** Columns under which a pane is that of a phone. */
const NARROW = 60;
/** Bracketed paste: the terminal marks what comes from the clipboard. */
const PASTE = { on: "\x1b[?2004h", start: "\x1b[200~", end: "\x1b[201~" };

interface ReadlineOptions {
  onExit: () => void;
  onUpdate: () => void; // after each command (refresh status bar + persist)
  /**
   * After each executed line, with whether it succeeded and the cwd it left
   * the session in. A command that keeps running (ping, tail -f) is reported
   * when it starts. Used for progress tracking; optional so the editor stays
   * usable without it.
   */
  onCommand?: (line: string, success: boolean, cwd?: string, language?: "sql") => void;
  /** Show, dimmed, how the last similar command went on. */
  suggestions?: () => boolean;
  /** Change what the keyboard sent: a phone's key bar has its own Ctrl. */
  translate?: (data: string) => string;
}

export class ReadlineShell {
  private term: Terminal;
  private session: ReplSession;
  private opts: ReadlineOptions;

  private buffer = "";
  private cursor = 0;
  private histIndex = -1; // -1 == editing a fresh line
  private stash = "";
  private killRing = "";

  /** The full-screen program that has the pane, and the rows it shows. */
  private frame: { shown: string[]; raw: boolean } | null = null;
  private disposed = false;

  /** A command still running (ping, sleep, read): Ctrl+C stops it. */
  private live: { run: LiveRun; timer: ReturnType<typeof setTimeout> | null; step?: LiveStep } | null = null;
  /** The line whose end is not known yet: it waits for a promise. */
  private unreported: { line: string; language?: "sql" } | null = null;
  /** The running command wants a line: what is typed goes to it, not to the shell. */
  private question: Question | null = null;

  /** Keys typed while a command ran: they are for the next prompt. */
  private ahead = "";
  /** Set while the text between the two marks of a paste arrives. */
  private pasting = false;
  /** What Ctrl+_ goes back to. */
  private undoStack: { buffer: string; cursor: number }[] = [];
  /** Alt+. pressed again goes one command further back. */
  private lastArgument: { at: number; length: number } | null = null;
  /** Waiting for a yes or no before a long list of options. */
  private listing: string[] | null = null;

  // Reverse search (Ctrl+R) state: where in the history the match is.
  private rsActive = false;
  private rsQuery = "";
  private rsAt = 0;
  private rsBefore = "";

  /** The prompt of this line: worked out once, since it may run commands. */
  private promptText = "";
  /** What the input line shows now, so the next redraw knows where it starts. */
  private drawn = { text: "", cursor: 0 };
  /** Column the input line starts at: not 0 after `echo -n`. */
  private column = 0;

  private subscriptions: { dispose: () => void }[] = [];

  constructor(term: Terminal, session: ReplSession, opts: ReadlineOptions) {
    this.term = term;
    this.session = session;
    this.opts = opts;
  }

  start(welcome = true) {
    if (welcome) {
      const cols = this.term.cols || 80;
      const banner = this.session.welcome(cols < NARROW);
      if (banner) this.term.write(wrapWords(banner, cols));
    }
    this.session.onOutput = (lines) => this.interject(lines);
    const size: PaneSize = (this.session.size ??= {});
    const measure = () => Object.assign(size, { columns: this.term.cols, rows: this.term.rows });
    measure();
    this.session.wake = () => this.wake();
    const resized = this.term.onResize?.(() => {
      measure();
      if (!this.frame) return;
      // What the old size showed is no use: draw all of it again.
      this.frame.shown = [];
      this.wake();
    });
    if (resized) this.subscriptions.push(resized);
    const typed = this.term.onData((d) => this.onData(this.opts.translate?.(d) ?? d));
    this.subscriptions.push(typed);
    this.term.write(PASTE.on);
    this.prompt();
    const { startWith } = this.session;
    if (!startWith) return;
    this.buffer = startWith;
    this.moveTo(startWith.length);
    this.acceptLine(false);
  }

  dispose() {
    this.disposed = true;
    if (this.live?.timer) clearTimeout(this.live.timer);
    this.live = null;
    this.session.close?.();
    this.subscriptions.forEach((s) => s.dispose());
  }

  focus() {
    this.term.focus();
  }

  private prompt() {
    this.drawn = { text: "", cursor: 0 };
    if (!this.live) this.promptText = this.session.prompt();
    this.refresh();
    if (this.ahead && !this.live) {
      const typed = this.ahead;
      this.ahead = "";
      this.onData(typed);
    }
  }

  /** The rest of the last command that began like this one. */
  private suggestion(): string {
    if (this.buffer === "" || this.cursor < this.buffer.length || this.question || this.rsActive || this.buffer.includes("\n") || this.opts.suggestions?.() === false) return "";
    const hist = this.session.commandHistory;
    for (let i = hist.length - 1; i >= 0; i--) if (hist[i].startsWith(this.buffer) && hist[i] !== this.buffer && !hist[i].includes("\n")) return hist[i].slice(this.buffer.length);
    return "";
  }

  /** Re-render the current input line in place. */
  private refresh() {
    if (this.rsActive) {
      this.renderReverseSearch();
      return;
    }
    if (this.question) {
      const shown = this.question.secret ? "" : this.buffer;
      this.draw(this.question.prompt, shown, Math.min(this.cursor, shown.length));
      return;
    }
    const rest = this.suggestion();
    this.draw(this.promptText, this.buffer + (rest && `\x1b[2m${rest}\x1b[0m`), this.cursor);
  }

  /**
   * Row and column the cursor is at after `text`, counting from where the
   * prompt starts. The terminal wraps long lines, so this depends on its width.
   */
  private position(text: string): { row: number; col: number } {
    const cols = this.term.cols || 80;
    let row = 0;
    let col = this.column;
    for (const char of text.replace(ESCAPES, "")) {
      if (char === "\n") {
        row++;
        col = 0;
        continue;
      }
      const width = widthOf(char);
      if (col + width > cols) {
        row++;
        col = 0;
      }
      col += width;
    }
    // A full row leaves the cursor at the start of the next one.
    return col === cols ? { row: row + 1, col: 0 } : { row, col };
  }

  /** Draw prompt and input over what was there, however many rows it takes. */
  private draw(prompt: string, input: string, cursor: number) {
    // A pasted tab always takes the same room, so that it is known where each row ends.
    const shown = (part: string) => prompt + part.replace(/\t/g, "    ");
    const text = shown(input);
    const before = shown(input.slice(0, cursor));
    const end = this.position(text);
    const target = this.position(before);
    const up = this.position(this.drawn.text.slice(0, this.drawn.cursor)).row;

    let out = (up > 0 ? `\x1b[${up}A` : "") + "\r" + (this.column > 0 ? `\x1b[${this.column}C` : "") + "\x1b[J" + text.replace(/\n/g, "\r\n");
    // The terminal only wraps when the next character comes: make it wrap now.
    if (end.col === 0 && end.row > 0 && !text.endsWith("\n")) out += "\r\n";
    if (end.row > target.row) out += `\x1b[${end.row - target.row}A`;
    if (end.row !== target.row || end.col !== target.col) out += "\r" + (target.col > 0 ? `\x1b[${target.col}C` : "");
    this.term.write(out);
    this.drawn = { text, cursor: before.length };
  }

  /** Leave the input line as it is and go to the line below it. */
  private newLine(after = "") {
    // The suggestion was never typed: it does not stay on the screen.
    if (this.drawn.text.startsWith("\x1b[2m", this.drawn.cursor)) {
      this.term.write("\x1b[J");
      this.drawn.text = this.drawn.text.slice(0, this.drawn.cursor);
    }
    const down = this.position(this.drawn.text).row - this.position(this.drawn.text.slice(0, this.drawn.cursor)).row;
    this.term.write((down > 0 ? `\x1b[${down}B` : "") + after + "\r\n");
    this.drawn = { text: "", cursor: 0 };
    this.column = 0;
  }

  // ---- Input dispatch -----------------------------------------------------

  private onData(data: string) {
    if (this.disposed) return;

    let i = 0;
    while (i < data.length) {
      if (this.live && this.frame) {
        i += this.programKey(splitKeys(data.slice(i))[0]);
        continue;
      }
      // While a command runs, Ctrl+C stops it. The rest waits for the prompt.
      if (this.live && !this.question) {
        const rest = data.slice(i);
        const stop = rest.lastIndexOf(CTRL_C);
        const pause = rest.indexOf(CTRL_Z);
        if (stop === -1 && pause !== -1) {
          this.ahead += rest.slice(0, pause);
          i += pause + 1;
          this.suspend();
          continue;
        }
        if (stop === -1) {
          this.ahead += rest;
          return;
        }
        this.ahead = "";
        i += stop + 1;
        this.term.write("^C\r\n");
        this.column = 0;
        this.interrupt();
        continue;
      }
      i += this.handleKey(data.slice(i));
    }
  }

  /** A key for the full-screen program. Returns how many characters it took. */
  private programKey(key: string): number {
    if (key === CTRL_Z) this.suspend();
    else if (key === CTRL_C && !this.frame!.raw) this.interrupt();
    else this.tick(key);
    return key.length;
  }

  private tick(answer?: string | null) {
    const { live } = this;
    if (!live) return;
    if (live.timer) clearTimeout(live.timer);
    this.follow(live.run.tick(answer));
  }

  /** Something outside changed: the running command looks again now. */
  private wake() {
    if (this.live && !this.disposed) this.tick(this.question ? null : undefined);
  }

  /** Ctrl+Z: leave the command as a stopped job. */
  private suspend() {
    const { live } = this;
    if (!live?.run.suspend) return;
    if (live.timer) clearTimeout(live.timer);
    if (!this.frame) this.newLine("^Z");
    this.question = null;
    this.clearLine();
    const lines = live.run.suspend();
    // The first is the empty line after ^Z, which is there already.
    this.follow({ lines: lines.slice(lines[0]?.content === "" ? 1 : 0), next: null, done: true });
  }

  /** Act on the first key of `data`. Returns how many characters it took. */
  private handleKey(data: string): number {
    if (this.pasting) return this.paste(data);
    if (this.listing) return this.answerListing(data[0]);
    const c = data[0];
    if (c === "\x1b") {
      const known = this.handleEscape(data);
      if (known > 0) return known;
      // Unknown escape: consume the whole CSI so it never leaks as text.
      // eslint-disable-next-line no-control-regex
      return (data.match(/^\x1b\[[0-9;]*[A-Za-z~]/) ?? data.match(/^\x1b[^]/) ?? [c])[0].length;
    }
    if (c !== "\x1f") this.lastArgument = null;
    if (this.rsActive && this.handleReverseSearchKey(c)) return 1;

    const action = this.keys[c];
    if (action) action();
    else if (c >= " ") {
      // A run of ordinary characters goes in at once.
      // eslint-disable-next-line no-control-regex
      const text = data.match(/^[^\x00-\x1f\x7f]+/)![0];
      this.insert(text);
      return text.length;
    }
    return 1;
  }

  /** Pasted text goes into the line as it is, line breaks included, and waits for Enter. */
  private paste(data: string): number {
    const end = data.indexOf(PASTE.end);
    const text = end === -1 ? data : data.slice(0, end);
    if (text) this.insert(text.replace(/\r\n?/g, "\n"));
    if (end === -1) return data.length;
    this.pasting = false;
    // The last line break of a copied command is not part of it.
    if (this.buffer.endsWith("\n") && this.cursor === this.buffer.length) this.change(this.buffer.replace(/\n+$/, ""), this.buffer.replace(/\n+$/, "").length);
    return end + PASTE.end.length;
  }

  private readonly keys: Record<string, () => void> = {
    "\r": () => this.acceptLine(),
    "\n": () => this.acceptLine(),
    "\x7f": () => this.erase(this.before(1), this.cursor), // Backspace
    "\b": () => this.erase(this.before(1), this.cursor), // Ctrl+H
    "\t": () => this.complete(),
    "\x03": () => this.abandon(), // Ctrl+C
    "\x04": () => this.endOfInput(), // Ctrl+D
    "\x01": () => this.moveTo(0), // Ctrl+A
    "\x05": () => this.moveToEnd(), // Ctrl+E
    "\x02": () => this.moveTo(this.before(1)), // Ctrl+B
    "\x06": () => this.moveRight(), // Ctrl+F
    "\x0b": () => this.kill(this.cursor, this.buffer.length), // Ctrl+K
    "\x15": () => this.kill(0, this.cursor), // Ctrl+U
    "\x17": () => this.kill(this.spaceBefore(), this.cursor), // Ctrl+W
    "\x19": () => this.insert(this.killRing), // Ctrl+Y
    "\x14": () => this.transpose(), // Ctrl+T
    "\x1f": () => this.undo(), // Ctrl+_
    "\x10": () => this.historyPrev(), // Ctrl+P
    "\x0e": () => this.historyNext(), // Ctrl+N
    "\x12": () => this.startReverseSearch(), // Ctrl+R
    "\x1a": () => (this.question ? this.suspend() : undefined), // Ctrl+Z
    "\x0c": () => {
      // Ctrl+L: the line being typed stays.
      this.term.write("\x1b[2J\x1b[H");
      this.column = 0;
      this.prompt();
    },
  };

  private readonly escapes: [string, () => void][] = (
    [
      [["\x1b[A", "\x1bOA"], () => this.historyPrev()],
      [["\x1b[B", "\x1bOB"], () => this.historyNext()],
      [["\x1b[C", "\x1bOC"], () => this.moveRight()],
      [["\x1b[D", "\x1bOD"], () => this.moveTo(this.before(1))],
      [["\x1b[H", "\x1b[1~", "\x1bOH"], () => this.moveTo(0)],
      [["\x1b[F", "\x1b[4~", "\x1bOF"], () => this.moveToEnd()],
      [["\x1b[3~"], () => this.erase(this.cursor, this.after(1))], // Delete
      [["\x1bb", "\x1b[1;5D", "\x1b[1;3D"], () => this.moveTo(this.wordStart())], // Alt+B, Ctrl+Left
      [["\x1bf", "\x1b[1;5C", "\x1b[1;3C"], () => this.moveWordRight()], // Alt+F, Ctrl+Right
      [["\x1bd", "\x1b[3;5~"], () => this.kill(this.cursor, this.wordEnd())], // Alt+D, Ctrl+Delete
      [["\x1b\x7f", "\x1b\b"], () => this.kill(this.wordStart(), this.cursor)], // Alt+Backspace
      [["\x1bu"], () => this.recase((w) => w.toUpperCase())],
      [["\x1bl"], () => this.recase((w) => w.toLowerCase())],
      [["\x1bc"], () => this.recase((w) => w.replace(/[\p{L}\p{N}]/u, (c) => c.toUpperCase()))],
      [["\x1b<"], () => this.historyGo(this.session.commandHistory.length - 1)],
      [["\x1b>"], () => this.historyGo(-1)],
      [["\x1b.", "\x1b_"], () => this.insertLastArgument()],
      [[PASTE.start], () => (this.pasting = true)],
    ] as [string[], () => void][]
  ).flatMap(([keys, act]) => keys.map((k): [string, () => void] => [k, act])).sort(([a], [b]) => b.length - a.length);

  /** Returns the number of input chars consumed (0 if not an escape we know). */
  private handleEscape(data: string): number {
    const found = this.escapes.find(([k]) => data.startsWith(k));
    // Any key that moves keeps the command the search found.
    if (this.rsActive) this.endReverseSearch(true);
    if (!found) return 0;
    if (!/^\x1b[._]/.test(found[0])) this.lastArgument = null; // eslint-disable-line no-control-regex
    found[1]();
    return found[0].length;
  }

  // ---- Editing primitives -------------------------------------------------

  private moveTo(cursor: number) {
    this.cursor = cursor;
    this.refresh();
  }

  /** At the end of the line, going right takes the suggestion. */
  private moveToEnd() {
    const rest = this.suggestion();
    if (rest) this.insert(rest);
    else this.moveTo(this.buffer.length);
  }

  private moveRight() {
    if (this.cursor === this.buffer.length) this.moveToEnd();
    else this.moveTo(this.after(1));
  }

  private moveWordRight() {
    const rest = this.suggestion();
    if (rest) this.insert(rest.match(/^[^\p{L}\p{N}]*[\p{L}\p{N}]*/u)![0] || rest);
    else this.moveTo(this.wordEnd());
  }

  /** The place `n` characters before or after the cursor. An emoji is one character. */
  private before(n: number): number {
    return this.cursor - [...this.buffer.slice(0, this.cursor)].slice(-n).join("").length;
  }
  private after(n: number): number {
    return this.cursor + [...this.buffer.slice(this.cursor)].slice(0, n).join("").length;
  }

  private change(buffer: string, cursor: number) {
    this.undoStack.push({ buffer: this.buffer, cursor: this.cursor });
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.buffer = buffer;
    this.cursor = cursor;
    this.refresh();
  }

  private undo() {
    const last = this.undoStack.pop();
    if (!last) return;
    this.buffer = last.buffer;
    this.moveTo(last.cursor);
  }

  private insert(text: string) {
    if (text) this.change(this.buffer.slice(0, this.cursor) + text + this.buffer.slice(this.cursor), this.cursor + text.length);
    // `read -n 1` does not wait for Enter.
    const { chars } = this.question ?? {};
    if (chars === undefined || this.buffer.length < chars) return;
    const [line, more] = [this.buffer.slice(0, chars), this.buffer.slice(chars)];
    this.column = this.position(this.drawn.text).col;
    this.clearLine();
    this.answer(line);
    if (more) this.onData(more);
  }

  private erase(from: number, to: number) {
    if (from < to) this.change(this.buffer.slice(0, from) + this.buffer.slice(to), from);
  }

  /** Erase and keep, for Ctrl+Y. */
  private kill(from: number, to: number) {
    if (from >= to) return;
    this.killRing = this.buffer.slice(from, to);
    this.erase(from, to);
  }

  private spaceBefore(): number {
    return this.buffer.slice(0, this.cursor).search(/\S*\s*$/);
  }

  private wordStart(): number {
    let i = this.cursor;
    while (i > 0 && !WORD.test(this.buffer[i - 1])) i--;
    while (i > 0 && WORD.test(this.buffer[i - 1])) i--;
    return i;
  }

  private wordEnd(): number {
    let i = this.cursor;
    while (i < this.buffer.length && !WORD.test(this.buffer[i])) i++;
    while (i < this.buffer.length && WORD.test(this.buffer[i])) i++;
    return i;
  }

  private recase(how: (word: string) => string) {
    const end = this.wordEnd();
    this.change(this.buffer.slice(0, this.cursor) + how(this.buffer.slice(this.cursor, end)) + this.buffer.slice(end), end);
  }

  /** Swap the two characters around the cursor. */
  private transpose() {
    const at = Math.min(this.cursor, this.buffer.length - 1);
    if (at < 1) return;
    this.change(this.buffer.slice(0, at - 1) + this.buffer[at] + this.buffer[at - 1] + this.buffer.slice(at + 1), at + 1);
  }

  /** Ctrl+C at the prompt. */
  private abandon() {
    this.newLine("^C");
    this.clearLine();
    if (this.live) {
      this.interrupt();
      return;
    }
    this.session.cancel?.();
    this.prompt();
  }

  /** Ctrl+D: deletes forward, or on an empty line ends the input. */
  private endOfInput() {
    if (this.buffer.length > 0) this.erase(this.cursor, this.after(1));
    else if (this.question) this.answer(null);
    else {
      // Runs `exit` through the session, so inside a container it leaves
      // the container instead of closing the pane.
      this.insert(this.session.farewell ?? "exit");
      this.acceptLine();
    }
  }

  private clearLine() {
    this.buffer = "";
    this.cursor = 0;
    this.histIndex = -1;
    this.undoStack = [];
  }

  // ---- History ------------------------------------------------------------

  /** Show the command `n` places back; -1 is the line that was being typed. */
  private historyGo(n: number) {
    const hist = this.session.commandHistory;
    if (this.question || n >= hist.length || n < -1 || n === this.histIndex) return;
    if (this.histIndex === -1) this.stash = this.buffer;
    this.histIndex = n;
    this.buffer = n === -1 ? this.stash : hist[hist.length - 1 - n];
    this.undoStack = [];
    this.moveTo(this.buffer.length);
  }

  private historyPrev() {
    this.historyGo(this.histIndex + 1);
  }

  private historyNext() {
    if (this.histIndex >= 0) this.historyGo(this.histIndex - 1);
  }

  /** Alt+.: the last word of the command before, and of the one before that... */
  private insertLastArgument() {
    const hist = this.session.commandHistory;
    const at = this.lastArgument ? this.lastArgument.at - 1 : hist.length - 1;
    if (at < 0 || this.question) return;
    const word = hist[at].match(/(?:"[^"]*"|'[^']*'|\\.|[^\s"'\\])+\s*$/)?.[0].trim() ?? "";
    const from = this.cursor - (this.lastArgument?.length ?? 0);
    this.change(this.buffer.slice(0, from) + word + this.buffer.slice(this.cursor), from + word.length);
    this.lastArgument = { at, length: word.length };
  }

  // ---- Reverse search (Ctrl+R) -------------------------------------------

  private startReverseSearch() {
    if (this.question) return;
    this.rsActive = true;
    this.rsQuery = "";
    this.rsBefore = this.buffer;
    this.rsAt = this.session.commandHistory.length;
    this.refresh();
  }

  private renderReverseSearch() {
    const found = this.rsQuery === "" || this.found().includes(this.rsQuery);
    const match = this.rsQuery === "" ? this.rsBefore : this.found();
    this.draw(`(${found ? "" : "failed "}reverse-i-search)\`${this.rsQuery}': `, match, found && this.rsQuery ? match.lastIndexOf(this.rsQuery) : match.length);
  }

  private found(): string {
    return this.session.commandHistory[this.rsAt] ?? this.rsBefore;
  }

  /** Look for the query from this place of the history back. */
  private search(from: number) {
    const hist = this.session.commandHistory;
    for (let i = Math.min(from, hist.length - 1); i >= 0; i--) {
      if (!hist[i].includes(this.rsQuery) || (i < this.rsAt && hist[i] === hist[this.rsAt])) continue;
      this.rsAt = i;
      return;
    }
  }

  /** Whether the key was for the search. Any other ends it and does what it does. */
  private handleReverseSearchKey(c: string): boolean {
    if (c === "\x03" || c === "\x07") {
      this.endReverseSearch(false);
      return true;
    }
    if (c === "\x12") this.search(this.rsAt - 1);
    else if (c === "\x7f" || c === "\b") {
      this.rsQuery = this.rsQuery.slice(0, -1);
      this.rsAt = this.session.commandHistory.length;
      if (this.rsQuery) this.search(this.rsAt);
    } else if (c >= " ") {
      this.rsQuery += c;
      this.search(this.rsAt);
    } else {
      this.endReverseSearch(true);
      return false;
    }
    this.refresh();
    return true;
  }

  private endReverseSearch(accept: boolean) {
    this.rsActive = false;
    this.buffer = accept && this.rsQuery ? this.found() : this.rsBefore;
    this.histIndex = -1;
    this.moveTo(this.buffer.length);
  }

  // ---- Tab completion -----------------------------------------------------

  private complete() {
    if (this.question) return;
    const before = this.buffer.slice(0, this.cursor);
    const { word, options, suffix = " " } = this.session.complete(before);
    if (options.length === 0) return;

    if (options.length === 1) {
      const [completed] = options;
      this.replaceWord(word, /[/=]$/.test(completed) ? completed : completed + suffix);
      return;
    }
    const common = this.commonPrefix(options);
    if (common.length > word.length) this.replaceWord(word, common);
    else if (options.length > MANY_OPTIONS) {
      this.newLine();
      this.term.write(`Display all ${options.length} possibilities? (y or n)`);
      this.listing = options;
    } else this.list(options);
  }

  private answerListing(key: string): number {
    const options = this.listing!;
    if (/[yY \t]/.test(key)) {
      this.listing = null;
      this.term.write("\r\n");
      this.list(options);
    } else if (/[nN\x03\x7f\x1b]/.test(key)) { // eslint-disable-line no-control-regex
      this.listing = null;
      this.term.write("\r\n");
      this.refresh();
    }
    return 1;
  }

  /** The options in columns, like ls: only the last part of a path. Then the line again. */
  private list(options: string[]) {
    const names = options.map((o) => o.replace(/^.*\/(?=.)/, "").replace(/\\(.)/g, "$1"));
    const width = Math.max(...names.map((n) => n.length)) + 2;
    const columns = Math.max(1, Math.floor((this.term.cols || 80) / width));
    const rows = Math.ceil(names.length / columns);
    const lines = Array.from({ length: rows }, (_, r) =>
      names
        .filter((_, i) => i % rows === r)
        .map((n) => (n.endsWith("/") ? `\x1b[1;94m${n.slice(0, -1)}\x1b[0m/` : n) + " ".repeat(width - n.length))
        .join("")
        .trimEnd()
    );
    if (this.drawn.text) this.newLine();
    this.term.write(lines.join("\r\n") + "\r\n");
    this.refresh();
  }

  private replaceWord(oldWord: string, replacement: string) {
    const start = this.cursor - oldWord.length;
    this.change(this.buffer.slice(0, start) + replacement + this.buffer.slice(this.cursor), start + replacement.length);
  }

  private commonPrefix(items: string[]): string {
    let prefix = items[0] ?? "";
    for (const it of items) while (!it.startsWith(prefix)) prefix = prefix.slice(0, -1);
    return prefix;
  }

  // ---- Command execution --------------------------------------------------

  /** @param typed false for a line nobody typed: the page does not hear of it. */
  private acceptLine(typed = true) {
    const line = this.buffer;
    this.newLine();
    this.clearLine();

    if (this.question) {
      this.answer(line);
      return;
    }

    // The line may end the program it was typed in.
    const { language } = this.session;
    const res = this.session.execute(line);
    if (res.echo && res.echo !== line) this.term.write(res.echo.replace(/\n/g, "\r\n") + "\r\n");

    if (typed && res.until) this.unreported = { line, language };
    else if (typed) this.report(line, res, language);

    if (res.clear) this.term.write("\x1b[2J\x1b[H");
    if (res.stream) {
      this.live = { run: res.stream, timer: null };
      this.follow({ next: res.stream.delay, ...res });
      return;
    }
    this.follow({ next: null, done: true, ...res });
  }

  /** Tell the page about a command, and how it went. */
  private report(line: string, { code, lines, source, more }: Pick<LiveStep, "code" | "lines" | "source" | "more">, language?: "sql") {
    if (line.trim() === "" || more) return;
    const failed = code !== undefined ? code !== 0 : lines.some((l) => l.type === "error" && !l.info);
    // A command typed over several lines counts as one.
    this.opts.onCommand?.(source?.includes("\n") ? source : line, !failed, this.session.currentPath, language);
  }

  private writeLines(lines: TerminalLine[]) {
    if (lines.length === 0) return;
    const open = lines[lines.length - 1].partial;
    // Commands write "\n"; a terminal also needs to be told to go back to the left.
    this.term.write(lines.map((l) => lineToAnsi(l).replace(/\r?\n/g, "\r\n")).join("\r\n") + (open ? "" : "\r\n"));
    this.column = open ? this.position(lineToAnsi(lines[lines.length - 1]).split("\n").pop()!).col : 0;
  }

  /** Print something above the line being typed. */
  private interject(lines: TerminalLine[]) {
    if (this.disposed) return;
    if (this.live) {
      // A full-screen program is not drawn over: it shows when that ends.
      if (this.frame) this.held.push(...lines);
      else this.writeLines(lines);
      return;
    }
    const up = this.position(this.drawn.text.slice(0, this.drawn.cursor)).row;
    this.term.write((up > 0 ? `\x1b[${up}A` : "") + "\r\x1b[J");
    this.drawn = { text: "", cursor: 0 };
    this.column = 0;
    this.writeLines(lines);
    this.refresh();
  }

  // ---- Commands that take their time -----------------------------------------

  /** Output that came while a full-screen program had the pane. */
  private held: TerminalLine[] = [];

  /** Show a frame, writing only the rows that changed. */
  private drawFrame({ lines, cursor, raw = false }: Frame) {
    let out = "\x1b[?25l";
    // The other screen of the terminal: what was there comes back later.
    if (!this.frame) out += "\x1b[?1049h\x1b[?7l\x1b[2J";
    const shown = this.frame?.shown ?? [];
    if (shown.length === 0) out += "\x1b[2J";
    for (let i = 0; i < Math.max(lines.length, shown.length); i++) if (lines[i] !== shown[i]) out += `\x1b[${i + 1};1H${lines[i] ?? ""}\x1b[0m\x1b[K`;
    if (cursor) out += `\x1b[${cursor[0] + 1};${cursor[1] + 1}H\x1b[?25h`;
    this.term.write(out);
    this.frame = { shown: lines, raw };
  }

  private leaveFrame() {
    if (!this.frame) return;
    this.frame = null;
    this.term.write("\x1b[?7h\x1b[?1049l\x1b[?25h");
    this.writeLines(this.held.splice(0));
  }

  /** Print what a command wrote and set up whatever it waits for. */
  private follow(step: LiveStep) {
    if (this.unreported !== null && !step.until) {
      const { line, language } = this.unreported;
      this.unreported = null;
      this.report(line, step, language);
    }
    if (!step.frame) this.leaveFrame();
    if (this.frame) this.held.push(...step.lines);
    else this.writeLines(step.lines);
    this.question = step.ask ?? null;
    if (step.frame) this.drawFrame(step.frame);
    if (step.exit) {
      this.live = null;
      this.opts.onExit();
      return;
    }
    if (step.done || !this.live) {
      this.live = null;
      this.opts.onUpdate();
      this.prompt();
      return;
    }
    if (this.question) {
      this.prompt();
      // `read -t` gives up after a while.
      if (step.next !== null) this.wakeAt(step.next, () => {
        this.newLine();
        this.clearLine();
      });
      return;
    }
    if (step.until) {
      const { live } = this;
      const on = () => {
        if (!this.disposed && this.live === live && live?.step === step) this.tick();
      };
      live!.step = step;
      step.until.then(on, on);
      return;
    }
    // A frame that waits for a key has no next step of its own.
    if (step.next === null && step.frame) return;
    this.wakeAt(step.next ?? 0);
  }

  /** Go on with the running command after some time. */
  private wakeAt(ms: number, before?: () => void) {
    const live = this.live!;
    live.timer = setTimeout(() => {
      if (this.disposed || this.live !== live) return;
      before?.();
      this.question = null;
      this.follow(live.run.tick());
    }, ms);
  }

  /** The line the running command asked for; null for Ctrl+D. */
  private answer(line: string | null) {
    this.question = null;
    if (this.live?.timer) clearTimeout(this.live.timer);
    if (this.live) this.follow(this.live.run.tick(line));
  }

  private interrupt() {
    const { live } = this;
    if (!live) return;
    if (!live.run.signal) this.question = null;
    const step = live.run.signal ? live.run.signal() : { lines: live.run.interrupt(), next: null, done: true };
    // `trap '' INT`: it goes on as if nothing had happened, with the time it was waiting for.
    if (!step) return this.question ? this.prompt() : undefined;
    if (live.timer) clearTimeout(live.timer);
    this.question = null;
    this.follow(step);
  }

  // ---- External control (tutorial suggestions) ------------

  /** Type a command into the prompt without running it. */
  setBuffer(cmd: string) {
    // A command that only shows something gives way; an editor or a question does not.
    if (this.live && !this.question && !this.frame?.raw) this.interrupt();
    if (this.live) return;
    this.clearLine();
    this.buffer = cmd;
    this.moveTo(cmd.length);
    this.focus();
  }
}
