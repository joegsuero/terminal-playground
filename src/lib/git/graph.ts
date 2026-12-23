/**
 * The lines `git log --graph` draws beside the commits. It keeps one column per
 * line of history and moves through the same states as git's own graph.c, so the
 * drawing is the same to the last space.
 */

interface Column {
  commit: string;
  colour: number;
}

type State = "padding" | "skip" | "pre-commit" | "commit" | "post-merge" | "collapsing";

const COLOURS = ["31", "32", "33", "34", "35", "36", "1;31", "1;32", "1;33", "1;34", "1;35", "1;36"];

export class Graph {
  private commit = "";
  private parents: string[] = [];
  private width = 0;
  private expansion = 0;
  private state: State = "padding";
  private before: State = "padding";
  private index = 0;
  private indexBefore = 0;
  /** 0 when the first parent is to the left of the merge, 1 when it is below. */
  private layout = 0;
  private added = 0;
  private addedBefore = 0;
  private columns: Column[] = [];
  private next: Column[] = [];
  private mapping: number[] = [];
  private oldMapping: number[] = [];
  private colour = COLOURS.length - 1;

  constructor(private coloured: boolean) {}

  /** @param parents only those that will be shown */
  update(commit: string, parents: string[]): void {
    this.commit = commit;
    this.parents = parents;
    this.indexBefore = this.index;
    this.updateColumns();
    this.expansion = 0;
    this.state = this.state !== "padding" ? "skip" : this.needsRoom() ? "pre-commit" : "commit";
  }

  /** Whether everything about the commit is drawn. */
  get finished(): boolean {
    return this.state === "padding";
  }

  private get dashed() {
    return this.parents.length + this.layout - 3;
  }

  private needsRoom(): boolean {
    return this.parents.length >= 3 && this.index < this.columns.length - 1 && this.expansion < this.dashed * 2;
  }

  private updateColumns(): void {
    this.columns = this.next;
    this.next = [];
    this.mapping = Array(2 * (this.columns.length + this.parents.length)).fill(-1);
    this.width = 0;
    this.addedBefore = this.added;
    this.added = 0;
    let seen = false;
    let known = true;
    for (let i = 0; i <= this.columns.length; i++) {
      if (i === this.columns.length) {
        if (seen) break;
        known = false;
      }
      const at = this.columns[i]?.commit ?? this.commit;
      if (at !== this.commit) {
        this.insert(at, -1);
        continue;
      }
      seen = true;
      this.index = i;
      this.layout = -1;
      for (const p of this.parents) {
        if (this.parents.length > 1 || !known) this.colour = (this.colour + 1) % COLOURS.length;
        this.insert(p, i);
      }
      if (this.parents.length === 0) this.width += 2;
    }
    while (this.mapping.length > 1 && this.mapping[this.mapping.length - 1] < 0) this.mapping.pop();
  }

  private insert(commit: string, index: number): void {
    let i = this.next.findIndex((c) => c.commit === commit);
    if (i < 0) i = this.next.push({ commit, colour: this.columns.find((c) => c.commit === commit)?.colour ?? this.colour }) - 1;
    let at: number;
    if (this.parents.length > 1 && index > -1 && this.layout === -1) {
      const distance = index - i;
      this.layout = distance > 0 ? 0 : 1;
      this.added = this.parents.length + this.layout - 2;
      at = this.width + (this.layout - 1) * (distance > 1 ? 2 * distance - 3 : 1);
      this.width += 2 * this.layout;
    } else if (this.added > 0 && i === this.mapping[this.width - 2]) {
      at = this.width - 2;
      this.added = -1;
    } else {
      at = this.width;
      this.width += 2;
    }
    this.mapping[at] = i;
  }

  private go(state: State): void {
    this.before = this.state;
    this.state = state;
  }

  private settled(): boolean {
    return this.mapping.every((target, i) => target < 0 || target === Math.floor(i / 2));
  }

  private paint(column: Column | undefined, char: string): string {
    return this.coloured && column ? `\x1b[${COLOURS[column.colour]}m${char}\x1b[m` : char;
  }

  /** The next line of the drawing, and whether it is the one with the commit's star. */
  line(): { text: string; isCommit: boolean } {
    const state = this.state;
    let drawn = 0;
    let text = "";
    const put = (char: string, column?: Column) => {
      text += column ? this.paint(column, char) : char;
      drawn += char.length;
    };
    switch (state) {
      case "padding":
        for (const c of this.next) {
          put("|", c);
          put(" ");
        }
        break;
      case "skip":
        put("...");
        this.go(this.needsRoom() ? "pre-commit" : "commit");
        break;
      case "pre-commit":
        this.preCommit(put);
        break;
      case "commit":
        this.commitLine(put);
        break;
      case "post-merge":
        this.postMerge(put);
        break;
      case "collapsing":
        this.collapse(put);
    }
    return { text: text + " ".repeat(Math.max(0, this.width - drawn)), isCommit: state === "commit" };
  }

  /** A line that only carries the columns on, wherever the drawing is. */
  padding(): string {
    if (this.state !== "commit") return this.line().text;
    let text = "";
    let drawn = 0;
    this.columns.forEach((c) => {
      const room = c.commit === this.commit && this.parents.length > 2 ? (this.parents.length - 2) * 2 : 1;
      text += this.paint(c, "|") + " ".repeat(room);
      drawn += 1 + room;
    });
    this.before = "padding";
    return text + " ".repeat(Math.max(0, this.width - drawn));
  }

  private preCommit(put: (char: string, column?: Column) => void): void {
    let seen = false;
    this.columns.forEach((c, i) => {
      if (c.commit === this.commit) {
        seen = true;
        put("|", c);
        put(" ".repeat(this.expansion));
      } else if (seen && (this.expansion > 0 || (this.before === "post-merge" && this.indexBefore < i))) put("\\", c);
      else put("|", c);
      put(" ");
    });
    this.expansion++;
    if (!this.needsRoom()) this.go("commit");
  }

  private commitLine(put: (char: string, column?: Column) => void): void {
    let seen = false;
    for (let i = 0; i <= this.columns.length; i++) {
      if (i === this.columns.length && seen) break;
      const c = this.columns[i];
      if ((c?.commit ?? this.commit) === this.commit) {
        seen = true;
        put("*");
        for (let k = 0; k < this.dashed; k++) {
          const to = this.next[this.mapping[(this.index + k + 2) * 2]];
          put("-", to);
          put(k === this.dashed - 1 ? "." : "-", to);
        }
      } else if (seen && (this.added > 1 || (this.added === 1 && this.before === "post-merge" && this.addedBefore > 0 && this.indexBefore < i))) put("\\", c);
      else if (!(seen && this.added === 1) && this.before === "collapsing" && this.oldMapping[2 * i + 1] === i && this.mapping[2 * i] < i) put("/", c);
      else put("|", c);
      put(" ");
    }
    this.go(this.parents.length > 1 ? "post-merge" : this.settled() ? "padding" : "collapsing");
  }

  private postMerge(put: (char: string, column?: Column) => void): void {
    let seen = false;
    let parent: Column | undefined;
    for (let i = 0; i <= this.columns.length; i++) {
      if (i === this.columns.length && seen) break;
      const c = this.columns[i];
      const at = c?.commit ?? this.commit;
      if (at === this.commit) {
        seen = true;
        let kind = this.layout;
        this.parents.forEach((p, j) => {
          put("/|\\"[kind], this.next.find((n) => n.commit === p));
          if (kind < 2) kind++;
          else if (this.added > 0 || j < this.parents.length - 1) put(" ");
        });
        if (this.added === 0) put(" ");
      } else if (seen) {
        put(this.added > 0 ? "\\" : "|", c);
        put(" ");
      } else {
        put("|", c);
        if (this.layout !== 0 || i !== this.index - 1) {
          if (parent) put("_", parent);
          else put(" ");
        }
      }
      if (at === this.parents[0]) parent = c;
    }
    this.go(this.settled() ? "padding" : "collapsing");
  }

  private collapse(put: (char: string, column?: Column) => void): void {
    const old = this.mapping;
    const now: number[] = Array(old.length).fill(-1);
    let edge = -1;
    let edgeTarget = -1;
    const flat = (from: number, target: number, at: number) => {
      if (edge !== -1) return;
      edge = at;
      edgeTarget = target;
      for (let j = target * 2 + 3; j < from - 2; j += 2) now[j] = target;
    };
    old.forEach((target, i) => {
      if (target < 0) return;
      if (target * 2 === i) now[i] = target;
      else if (now[i - 1] < 0) {
        now[i - 1] = target;
        flat(i, target, i);
      } else if (now[i - 1] !== target) {
        now[i - 2] = target;
        flat(i, target, i - 1);
      }
    });
    this.oldMapping = [...now];
    if (now[now.length - 1] < 0) now.pop();
    let horizontal = false;
    for (let i = 0; i < now.length; i++) {
      const target = now[i];
      if (target < 0) put(" ");
      else if (target * 2 === i) put("|", this.next[target]);
      else if (target === edgeTarget && i !== edge - 1) {
        if (i !== target * 2 + 3) now[i] = -1;
        horizontal = true;
        put("_", this.next[target]);
      } else {
        if (horizontal && i < edge) now[i] = -1;
        put("/", this.next[target]);
      }
    }
    this.mapping = now;
    if (this.settled()) this.go("padding");
  }
}
