/**
 * A readline-style line editor that drives one xterm terminal against any
 * ReplSession (Linux or Docker). xterm only renders and emits raw key data, so
 * all line editing (cursor movement, kill/yank, history, completion, reverse
 * search) lives here.
 */
import type { Terminal } from "@xterm/xterm";
import { ReplSession, EditorRequest, LiveRun, LiveStep, Question } from "./repl";
import { lineToAnsi } from "./ansi";
import type { TerminalLine } from "@/types/types";

const CTRL_C = String.fromCharCode(3);

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** Columns a character takes: two for CJK and most emoji. */
const widthOf = (char: string) => {
  const code = char.codePointAt(0)!;
  return code >= 0x1100 && /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1faff}]/u.test(char) ? 2 : 1;
};

interface ReadlineOptions {
  onEditor: (req: EditorRequest) => void;
  onExit: () => void;
  onUpdate: () => void; // after each command (refresh status bar + persist)
  /**
   * After each executed line, with whether it succeeded and the cwd it left
   * the session in. A command that keeps running (ping, tail -f) is reported
   * when it starts. Used for progress tracking; optional so the editor stays
   * usable without it.
   */
  onCommand?: (line: string, success: boolean, cwd?: string) => void;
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

  private editorOpen = false;
  private disposed = false;

  /** A command still running (ping, sleep, read): Ctrl+C stops it. */
  private live: { run: LiveRun; timer: ReturnType<typeof setTimeout> | null } | null = null;
  /** The running command wants a line: what is typed goes to it, not to the shell. */
  private question: Question | null = null;

  // Reverse search (Ctrl+R) state.
  private rsActive = false;
  private rsQuery = "";

  /** What the input line shows now, so the next redraw knows where it starts. */
  private drawn = { text: "", cursor: 0 };
  /** Column the input line starts at: not 0 after `echo -n`. */
  private column = 0;

  private dataSub?: { dispose: () => void };

  constructor(term: Terminal, session: ReplSession, opts: ReadlineOptions) {
    this.term = term;
    this.session = session;
    this.opts = opts;
  }

  start(welcome = true) {
    if (welcome) {
      const banner = this.session.welcome();
      if (banner) this.term.write(banner);
    }
    this.session.onOutput = (lines) => this.interject(lines);
    this.dataSub = this.term.onData((d) => this.onData(d));
    this.prompt();
  }

  dispose() {
    this.disposed = true;
    if (this.live?.timer) clearTimeout(this.live.timer);
    this.live = null;
    this.session.close?.();
    this.dataSub?.dispose();
  }

  focus() {
    this.term.focus();
  }

  private prompt() {
    this.drawn = { text: "", cursor: 0 };
    this.refresh();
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
    this.draw(this.session.prompt(), this.buffer, this.cursor);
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
    const text = prompt + input;
    const end = this.position(text);
    const target = this.position(prompt + input.slice(0, cursor));
    const up = this.position(this.drawn.text.slice(0, this.drawn.cursor)).row;

    let out = (up > 0 ? `\x1b[${up}A` : "") + "\r" + (this.column > 0 ? `\x1b[${this.column}C` : "") + "\x1b[J" + text.replace(/\n/g, "\r\n");
    // The terminal only wraps when the next character comes: make it wrap now.
    if (end.col === 0 && end.row > 0 && !text.endsWith("\n")) out += "\r\n";
    if (end.row > target.row) out += `\x1b[${end.row - target.row}A`;
    if (end.row !== target.row || end.col !== target.col) out += "\r" + (target.col > 0 ? `\x1b[${target.col}C` : "");
    this.term.write(out);
    this.drawn = { text, cursor: prompt.length + cursor };
  }

  /** Leave the input line as it is and go to the line below it. */
  private newLine() {
    const down = this.position(this.drawn.text).row - this.position(this.drawn.text.slice(0, this.drawn.cursor)).row;
    this.term.write((down > 0 ? `\x1b[${down}B` : "") + "\r\n");
    this.drawn = { text: "", cursor: 0 };
    this.column = 0;
  }

  // ---- Input dispatch -----------------------------------------------------

  private onData(data: string) {
    if (this.disposed || this.editorOpen) return;

    // While a command runs, the only key that matters is Ctrl+C.
    if (this.live && !this.question) {
      if (data.includes(CTRL_C)) {
        this.term.write("^C\r\n");
        this.column = 0;
        this.interrupt();
      }
      return;
    }

    let i = 0;
    while (i < data.length) {
      const c = data[i];

      // Escape sequences (arrows, home/end, delete).
      if (c === "\x1b") {
        const seq = data.slice(i);
        const consumed = this.handleEscape(seq);
        if (consumed > 0) {
          i += consumed;
          continue;
        }
        // Unknown escape: consume the whole CSI so it never leaks as text.
        // eslint-disable-next-line no-control-regex
        const m = seq.match(/^\x1b\[[0-9;]*[A-Za-z~]/) || seq.match(/^\x1b./);
        i += m ? m[0].length : 1;
        continue;
      }

      if (this.rsActive) {
        i += this.handleReverseSearchKey(c);
        continue;
      }

      switch (c) {
        case "\r": // Enter
        case "\n":
          this.acceptLine();
          break;
        case "\x7f": // Backspace
          this.backspace();
          break;
        case "\t": // Tab
          this.complete();
          break;
        case "\x03": // Ctrl+C
          this.term.write("^C");
          this.newLine();
          this.buffer = "";
          this.cursor = 0;
          this.histIndex = -1;
          if (this.live) {
            this.interrupt();
            return;
          }
          this.session.cancel?.();
          this.prompt();
          break;
        case "\x04": // Ctrl+D
          // Runs `exit` through the session, so inside a container it leaves
          // the container instead of closing the pane.
          if (this.buffer.length > 0) break;
          if (this.question) this.answer(null);
          else {
            this.insert("exit");
            this.acceptLine();
          }
          break;
        case "\x01": // Ctrl+A -> start of line
          this.cursor = 0;
          this.refresh();
          break;
        case "\x05": // Ctrl+E -> end of line
          this.cursor = this.buffer.length;
          this.refresh();
          break;
        case "\x02": // Ctrl+B -> left
          if (this.cursor > 0) this.cursor--;
          this.refresh();
          break;
        case "\x06": // Ctrl+F -> right
          if (this.cursor < this.buffer.length) this.cursor++;
          this.refresh();
          break;
        case "\x0b": // Ctrl+K -> kill to end
          this.killRing = this.buffer.slice(this.cursor);
          this.buffer = this.buffer.slice(0, this.cursor);
          this.refresh();
          break;
        case "\x15": // Ctrl+U -> kill to start
          this.killRing = this.buffer.slice(0, this.cursor);
          this.buffer = this.buffer.slice(this.cursor);
          this.cursor = 0;
          this.refresh();
          break;
        case "\x17": // Ctrl+W -> kill previous word
          this.killWord();
          break;
        case "\x19": // Ctrl+Y -> yank
          this.insert(this.killRing);
          break;
        case "\x0c": // Ctrl+L -> clear screen
          this.term.write("\x1b[2J\x1b[H");
          this.column = 0;
          this.prompt();
          break;
        case "\x12": // Ctrl+R -> reverse search
          this.startReverseSearch();
          break;
        default:
          if (c >= " " && c !== "\x7f") this.insert(c);
      }
      i++;
    }
  }

  /** Returns the number of input chars consumed (0 if not an escape we know). */
  private handleEscape(seq: string): number {
    const map: Record<string, () => void> = {
      "\x1b[A": () => this.historyPrev(),
      "\x1b[B": () => this.historyNext(),
      "\x1b[C": () => {
        if (this.cursor < this.buffer.length) this.cursor++;
        this.refresh();
      },
      "\x1b[D": () => {
        if (this.cursor > 0) this.cursor--;
        this.refresh();
      },
      "\x1b[H": () => {
        this.cursor = 0;
        this.refresh();
      },
      "\x1b[F": () => {
        this.cursor = this.buffer.length;
        this.refresh();
      },
      "\x1b[1~": () => {
        this.cursor = 0;
        this.refresh();
      },
      "\x1b[4~": () => {
        this.cursor = this.buffer.length;
        this.refresh();
      },
      "\x1b[3~": () => this.deleteForward(),
      "\x1bb": () => {
        this.cursor = this.prevWordStart();
        this.refresh();
      },
      "\x1bf": () => {
        this.cursor = this.nextWordEnd();
        this.refresh();
      },
    };
    const keys = Object.keys(map).sort((a, b) => b.length - a.length);
    for (const k of keys) {
      if (seq.startsWith(k)) {
        if (this.rsActive && (k === "\x1b[A" || k === "\x1b[B")) this.endReverseSearch(true);
        map[k]();
        return k.length;
      }
    }
    return 0;
  }

  // ---- Editing primitives -------------------------------------------------

  private insert(text: string) {
    this.buffer = this.buffer.slice(0, this.cursor) + text + this.buffer.slice(this.cursor);
    this.cursor += text.length;
    this.refresh();
  }

  private backspace() {
    if (this.cursor === 0) return;
    this.buffer = this.buffer.slice(0, this.cursor - 1) + this.buffer.slice(this.cursor);
    this.cursor--;
    this.refresh();
  }

  private deleteForward() {
    if (this.cursor >= this.buffer.length) return;
    this.buffer = this.buffer.slice(0, this.cursor) + this.buffer.slice(this.cursor + 1);
    this.refresh();
  }

  private prevWordStart(): number {
    let i = this.cursor;
    while (i > 0 && this.buffer[i - 1] === " ") i--;
    while (i > 0 && this.buffer[i - 1] !== " ") i--;
    return i;
  }

  private nextWordEnd(): number {
    let i = this.cursor;
    while (i < this.buffer.length && this.buffer[i] === " ") i++;
    while (i < this.buffer.length && this.buffer[i] !== " ") i++;
    return i;
  }

  private killWord() {
    const start = this.prevWordStart();
    this.killRing = this.buffer.slice(start, this.cursor);
    this.buffer = this.buffer.slice(0, start) + this.buffer.slice(this.cursor);
    this.cursor = start;
    this.refresh();
  }

  // ---- History ------------------------------------------------------------

  private historyPrev() {
    const hist = this.session.commandHistory;
    if (hist.length === 0 || this.question) return;
    if (this.histIndex === -1) this.stash = this.buffer;
    this.histIndex = Math.min(this.histIndex + 1, hist.length - 1);
    this.buffer = hist[hist.length - 1 - this.histIndex];
    this.cursor = this.buffer.length;
    this.refresh();
  }

  private historyNext() {
    const hist = this.session.commandHistory;
    if (this.histIndex === -1) return;
    this.histIndex--;
    this.buffer = this.histIndex === -1 ? this.stash : hist[hist.length - 1 - this.histIndex];
    this.cursor = this.buffer.length;
    this.refresh();
  }

  // ---- Reverse search (Ctrl+R) -------------------------------------------

  private startReverseSearch() {
    if (this.question) return;
    this.rsActive = true;
    this.rsQuery = "";
    this.renderReverseSearch();
  }

  private renderReverseSearch() {
    const match = this.findReverseMatch();
    this.draw(`(reverse-i-search)\`${this.rsQuery}': `, match, match.length);
  }

  private findReverseMatch(): string {
    const hist = this.session.commandHistory;
    for (let i = hist.length - 1; i >= 0; i--) {
      if (hist[i].includes(this.rsQuery)) return hist[i];
    }
    return "";
  }

  private handleReverseSearchKey(c: string): number {
    if (c === "\r" || c === "\n") {
      this.endReverseSearch(true);
      this.acceptLine();
      return 1;
    }
    if (c === "\x03" || c === "\x07") {
      // Ctrl+C / Ctrl+G cancels.
      this.endReverseSearch(false);
      return 1;
    }
    if (c === "\x7f") {
      this.rsQuery = this.rsQuery.slice(0, -1);
      this.renderReverseSearch();
      return 1;
    }
    if (c === "\x12") {
      // another Ctrl+R: keep current match (simplified)
      this.renderReverseSearch();
      return 1;
    }
    if (c >= " ") {
      this.rsQuery += c;
      this.renderReverseSearch();
      return 1;
    }
    return 1;
  }

  private endReverseSearch(accept: boolean) {
    if (!this.rsActive) return;
    this.rsActive = false;
    if (accept) {
      this.buffer = this.findReverseMatch();
      this.cursor = this.buffer.length;
    }
    this.histIndex = -1;
    this.refresh();
  }

  // ---- Tab completion -----------------------------------------------------

  private complete() {
    if (this.question) return;
    const before = this.buffer.slice(0, this.cursor);
    const { word, options } = this.session.complete(before);
    if (options.length === 0) return;

    if (options.length === 1) {
      const completed = options[0];
      this.replaceWord(word, completed.endsWith("/") ? completed : completed + " ");
      return;
    }

    const common = this.commonPrefix(options);
    if (common.length > word.length) {
      this.replaceWord(word, common);
    } else {
      // List the options (basenames only), then redraw prompt + buffer.
      const display = options.map((o) => o.replace(/\/$/, "").split("/").pop()).join("  ");
      this.newLine();
      this.term.write(display + "\r\n");
      this.refresh();
    }
  }

  private replaceWord(oldWord: string, replacement: string) {
    const start = this.cursor - oldWord.length;
    this.buffer = this.buffer.slice(0, start) + replacement + this.buffer.slice(this.cursor);
    this.cursor = start + replacement.length;
    this.refresh();
  }

  private commonPrefix(items: string[]): string {
    if (items.length === 0) return "";
    let prefix = items[0];
    for (const it of items) {
      while (!it.startsWith(prefix)) prefix = prefix.slice(0, -1);
    }
    return prefix;
  }

  // ---- Command execution --------------------------------------------------

  private acceptLine() {
    const line = this.buffer;
    this.newLine();
    this.buffer = "";
    this.cursor = 0;
    this.histIndex = -1;

    if (this.question) {
      this.answer(line);
      return;
    }

    this.session.columns = this.term.cols;
    const res = this.session.execute(line);
    if (res.echo && res.echo !== line) this.term.write(res.echo.replace(/\n/g, "\r\n") + "\r\n");

    if (line.trim() !== "" && !res.more) {
      const failed = res.code !== undefined ? res.code !== 0 : res.lines.some((l) => l.type === "error" && !l.info);
      const whole = this.session.commandHistory[this.session.commandHistory.length - 1];
      this.opts.onCommand?.(line === whole || !whole?.includes("\n") ? line : whole, !failed, this.session.currentPath);
    }

    if (res.clear) this.term.write("\x1b[2J\x1b[H");
    if (res.stream) {
      this.live = { run: res.stream, timer: null };
      this.follow({ next: res.stream.delay, ...res });
      return;
    }
    this.follow({ next: null, done: true, ...res });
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
    if (this.disposed || this.editorOpen) return;
    if (this.live) {
      this.writeLines(lines);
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

  /** Print what a command wrote and set up whatever it waits for. */
  private follow(step: Omit<LiveStep, "code">) {
    this.writeLines(step.lines);
    this.question = step.ask ?? null;
    if (step.editor) {
      this.editorOpen = true;
      this.opts.onEditor(step.editor);
      return;
    }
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
      return;
    }
    const { live } = this;
    live.timer = setTimeout(() => {
      if (!this.disposed && this.live === live) this.follow(live.run.tick());
    }, step.next ?? 0);
  }

  /** The line the running command asked for; null for Ctrl+D. */
  private answer(line: string | null) {
    this.question = null;
    if (this.live) this.follow(this.live.run.tick(line));
  }

  private interrupt() {
    const { live } = this;
    if (!live) return;
    if (live.timer) clearTimeout(live.timer);
    this.question = null;
    this.follow({ lines: live.run.interrupt(), next: null, done: true });
  }

  // ---- External control (tutorial suggestions, editor return) ------------

  /** Type a command into the prompt without running it. */
  setBuffer(cmd: string) {
    if (this.live) return;
    this.buffer = cmd;
    this.cursor = cmd.length;
    this.histIndex = -1;
    this.refresh();
    this.focus();
  }

  /** Called by the editor overlay after it closes. */
  resumeAfterEditor(savedMessage?: string) {
    this.editorOpen = false;
    if (savedMessage) this.term.write(savedMessage + "\r\n");
    // vim in the middle of a line or a script: the rest goes on now.
    if (this.live) this.follow(this.live.run.tick());
    else {
      this.opts.onUpdate();
      this.prompt();
    }
    this.focus();
  }
}
