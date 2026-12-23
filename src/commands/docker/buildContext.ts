/** The files a build may copy: those of its folder, or of another stage. */
import { globRegex, hasGlob } from "@/lib/glob";
import { FileSystemItem, newDirectory, VirtualFileSystem } from "@/lib/vfs";

export class BuildContext {
  private readonly rules: { regex: RegExp; keep: boolean }[] = [];

  /** @param ignore the text of its .dockerignore. */
  constructor(
    readonly files: VirtualFileSystem,
    readonly root: string,
    ignore = ""
  ) {
    for (const line of ignore.split("\n").map((l) => l.trim())) {
      if (!line || line.startsWith("#")) continue;
      const pattern = line.replace(/^!\s*/, "").replace(/^\.?\/+/, "").replace(/\/+$/, "");
      const source = pattern.split("**/").map((p) => p.split("**").map((q) => globRegex(q).source.replace(/^\^|\$$/g, "")).join(".*")).join("(?:.*/)?");
      this.rules.push({ regex: new RegExp(`^${source}(?:/.*)?$`), keep: line.startsWith("!") });
    }
  }

  private at(path: string) {
    return `${this.root}${path && `/${path}`}`;
  }

  /** Whether .dockerignore leaves it out. A folder it leaves out stays when a rule with "!" brings back something inside. */
  hides(path: string): boolean {
    let hidden = false;
    for (const { regex, keep } of this.rules) if (regex.test(path)) hidden = !keep;
    if (!hidden || !this.rules.some((r) => r.keep)) return hidden;
    return this.files.getItem(this.at(path))?.type !== "directory" || this.children(path).length === 0;
  }

  /** What a COPY source matches: paths inside the context. */
  match(pattern: string): string[] {
    const clean = pattern.replace(/^(\.{0,2}\/)+/, "").replace(/\/+$/, "").replace(/^\.$/, "");
    if (!hasGlob(clean)) return clean === "" || (this.files.exists(this.at(clean)) && !this.hides(clean)) ? [clean] : [];
    let found = [""];
    for (const part of clean.split("/")) {
      const regex = globRegex(part);
      found = found.flatMap((dir) => this.files.list(this.at(dir)).filter((i) => regex.test(i.name)).map((i) => (dir ? `${dir}/${i.name}` : i.name)));
    }
    return found.filter((p) => !this.hides(p)).sort();
  }

  /** It is there, but .dockerignore leaves it out. */
  ignored(path: string): boolean {
    const clean = path.replace(/^(\.?\/)+/, "").replace(/\/+$/, "");
    return clean !== "" && clean !== "." && this.files.exists(this.at(clean)) && this.hides(clean);
  }

  /** @param follow what a link leads to: for the names COPY gives, not for what is inside them. */
  get(path: string, follow = false): FileSystemItem | null {
    if (path === "") return newDirectory("");
    return follow ? this.files.stat(this.at(path)) : this.files.getItem(this.at(path));
  }

  children(path: string): string[] {
    return this.files.list(this.at(path)).map((i) => (path ? `${path}/${i.name}` : i.name)).filter((p) => !this.hides(p));
  }

  /** Every file under these paths. */
  walk(paths: string[]): { path: string; item: FileSystemItem }[] {
    return paths.flatMap((path) => {
      const item = this.get(path);
      if (!item) return [];
      return [{ path, item }, ...(item.type === "directory" ? this.walk(this.children(path)) : [])];
    });
  }

  /** Changes when any of these files does. */
  fingerprint(paths: string[]): string {
    return this.walk(paths).map(({ path, item }) => `${path}:${item.permissions}:${item.content ?? item.target ?? ""}`).join("|");
  }
}
