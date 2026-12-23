/** `docker build`: runs a Dockerfile, step by step, and keeps the files it leaves. */
import { ROOT, findUser } from "@/lib/access";
import { packTar, unpackTar, gunzip } from "@/lib/archive";
import { ContainerSession } from "@/lib/ContainerSession";
import type { BuildLayer, CachedStep, DockerEngine } from "@/lib/DockerEngine";
import { applyChanges } from "@/lib/fsChanges";
import { Interpreter } from "@/lib/interpreter";
import { Machine } from "@/lib/machine";
import { MountedFileSystem, transfer } from "@/lib/mounts";
import { FOREVER, Input, Interrupt, IO, nowhere, Pause, Running, Screen, textOf, waitOf } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { BINARY, FileSystemItem, newDirectory, newFile, VirtualFileSystem } from "@/lib/vfs";
import { parseUrl } from "@/lib/web";
import type { DockerImage } from "@/types/types";
import { err, note, out } from "@/commands/linux/util";
import { BuildContext } from "./buildContext";
import { lintDockerfile, ruleUrl, Warning, warningText } from "./buildLint";
import { BuildStep, Progress, ProgressMode } from "./buildProgress";
import type { ImageConfig } from "./catalog";
import { assignments, commandForm, excerpt, expandVars, Instruction, jsonForm, parseDockerfile, parseLine, words } from "./dockerfile";
import { emit } from "./events";
import { catalogDetails, detailsOf, historyOf, ImageDetails, imageFiles, layerOf } from "./files";
import { entriesOf, pushImage } from "./images";
import { applyInstruction, Mistake, Setting } from "./imageConfig";
import { networkFor } from "./net";
import { digestOf, findRemote, fullName, platformOf, splitName } from "./registry";
import { cannotStart } from "./runtime";
import { readLabels } from "./runOptions";
import { Client, DockerCommandFunction, DockerError, fail, findImage, formatSize, newId, notSimulated, parseRef, readOptions, refString, requireArgs, stableId } from "./util";

/** Instructions that make a layer, and so show up as a step. */
const STEPS = new Set(["RUN", "COPY", "ADD", "WORKDIR"]);

interface Stage {
  /** The name it was given with AS. */
  name?: string;
  from: string;
  instructions: Instruction[];
}

interface Built {
  image: ImageDetails;
  fs: MountedFileSystem;
  /** What it was made with, for the cache. */
  key: string;
  history: BuildLayer[];
}

const splitStages = (list: Instruction[]): { stages: Stage[]; globals: Instruction[] } => {
  const stages: Stage[] = [];
  const globals: Instruction[] = [];
  for (const x of list) {
    if (x.name === "FROM") {
      const [from, as, name] = x.args.split(" ");
      stages.push({ from, name: as?.toLowerCase() === "as" ? name : undefined, instructions: [x] });
    } else if (stages.length === 0) globals.push(x);
    else stages[stages.length - 1].instructions.push(x);
  }
  return { stages, globals };
};

/** Weight of the files a step left. Programs weigh more here than what they hold. */
const weigh = (items: (FileSystemItem | null)[], paths: string[]): number =>
  items.reduce((n, item, i) => {
    if (!item) return n;
    if (item.content?.startsWith(BINARY)) return n + 2_400_000;
    if (item.type === "directory") return n + (/\/(node_modules|site-packages)\/[^/]+$/.test(paths[i]) ? 1_100_000 : 0);
    return n + item.size;
  }, 0);

const quoted = (list: string[]) => `[${list.map((w) => JSON.stringify(w)).join(" ")}]`;
const nanoseconds = (seconds = 0) => JSON.stringify(seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60}m0s` : `${seconds}s`);

/** How `docker history` writes an instruction that only sets something. */
const settingText = (x: Instruction, value: string, config: ImageConfig): string => {
  switch (x.name) {
    case "CMD":
      return `CMD ${quoted(config.cmd)}`;
    case "ENTRYPOINT":
      return `ENTRYPOINT ${quoted(config.entrypoint)}`;
    case "EXPOSE":
      return `EXPOSE map[${words(value).map((p) => `${p.includes("/") ? p : `${p}/tcp`}:{}`).join(" ")}]`;
    case "VOLUME":
      return `VOLUME [${(jsonForm(value) ?? words(value)).join(" ")}]`;
    case "SHELL":
      return `SHELL [${config.shell!.join(" ")}]`;
    case "HEALTHCHECK": {
      const h = config.healthcheck!;
      return `HEALTHCHECK &{${quoted(h.test!)} ${nanoseconds(h.interval)} ${nanoseconds(h.timeout)} ${nanoseconds(h.startPeriod)} ${nanoseconds(h.startInterval)} '\\x${(h.retries ?? 0).toString(16).padStart(2, "0")}'}`;
    }
    case "ENV":
    case "LABEL":
      return `${x.name} ${assignments(value).map(([k, v]) => `${k}=${v}`).join(" ")}`;
    default:
      return `${x.name} ${value}`;
  }
};

/** A folder or a file put where a RUN sees it, and nobody else. */
interface RunMount {
  at: string;
  source: string;
  from: VirtualFileSystem;
  readOnly?: boolean;
}

const MOUNT_KEYS = new Set(["type", "target", "dst", "destination", "source", "src", "from", "id", "rw", "readwrite", "ro", "readonly", "sharing", "mode", "uid", "gid", "required", "env", "size"]);

interface BuildOptions {
  args: Record<string, string>;
  /** true, or the stages that are always built again. */
  noCache: true | string[];
  secrets: Map<string, string>;
  offline: boolean;
  platform?: string;
}

class Builder {
  /** Stages already built, by name and by number. */
  private readonly done = new Map<string, Built>();
  /** Images looked up in a registry. */
  private readonly found = new Map<string, Built>();
  /** Build arguments some ARG asked for. */
  readonly used = new Set<string>();
  readonly warnings: Warning[] = [];
  private contextSent = false;

  constructor(
    private readonly engine: DockerEngine,
    private readonly client: Client,
    private readonly context: BuildContext,
    private readonly text: string,
    private readonly file: string,
    private readonly progress: Progress,
    private readonly options: BuildOptions
  ) {}

  /** Stop, showing the lines at fault. */
  private stop(x: Instruction, why: string): never {
    return fail(`${excerpt(this.text, this.file, x.line, x.end)}\nERROR: failed to solve: ${why}`);
  }
  private parseError(x: Instruction, why: string): never {
    return this.stop(x, `dockerfile parse error on line ${x.line}: ${why}`);
  }

  /** A step that failed: it says so in the list, and then again with what it printed. */
  private broken(step: BuildStep, x: Instruction, why: string): never {
    this.progress.end(step, "error", why);
    this.progress.finish();
    const shown = step.timed.slice(-10).map((l) => `\n${l}`).join("");
    return fail(`------\n > ${step.title}:${shown}\n------\n${excerpt(this.text, this.file, x.line, x.end)}\nERROR: failed to solve: ${why}`);
  }

  private replace(x: Instruction, text: string, vars: Record<string, string>): string {
    try {
      return expandVars(text, vars, (name) => this.warnings.push({ rule: "UndefinedVar", text: `Usage of undefined variable '$${name}'`, line: x.line, end: x.end }));
    } catch (e) {
      return this.stop(x, `failed to process "${text}": ${(e as Error).message}`);
    }
  }

  /** Find an image and say so, before any stage is built. */
  resolve(ref: string, x: Instruction): Built {
    const known = this.done.get(ref.toLowerCase()) ?? this.found.get(ref);
    if (known) return known;
    if (ref === "") this.stop(x, "base name (${...}) should not be blank");
    const { repository, tag } = parseRef(ref);
    const full = `${fullName(repository)}:${tag}`;
    const local = findImage(this.engine, ref);
    let image: ImageDetails | null;
    if (ref === "scratch") image = catalogDetails("scratch", "latest");
    else {
      const step = this.progress.start(`[internal] load metadata for ${full}`);
      image = local ? detailsOf(this.engine, local.id, ref) : this.remote(step, x, ref, repository, tag, full);
      this.progress.end(step);
    }
    const built: Built = { image: image!, fs: imageFiles(image!), key: local?.id ?? ref, history: historyOf(this.engine, image!, local?.id) };
    this.found.set(ref, built);
    return built;
  }

  private remote(step: BuildStep, x: Instruction, ref: string, repository: string, tag: string, full: string): ImageDetails | null {
    const problem = (why: string) => this.broken(step, x, `${ref}: failed to resolve source metadata for ${full}: ${why}`);
    try {
      const remote = findRemote(this.engine, `${repository}:${tag}`);
      if (remote.kind === "catalog") return catalogDetails(repository, tag);
      if (remote.image.content) this.engine.contents = { ...this.engine.contents, [remote.image.id]: remote.image.content };
      return detailsOf(this.engine, remote.image.id, ref);
    } catch (e) {
      if (!(e instanceof DockerError)) throw e;
      if (/pull access denied/.test(e.message)) return problem("pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed");
      if (/manifest unknown/.test(e.message)) return problem(`${full}: not found`);
      return problem(`failed to do request: Head "https://${full.split("/")[0]}/v2/${splitName(repository).path}/manifests/${tag}": ${e.message.replace(/^.*": /, "")}`);
    }
  }

  *stage(stage: Stage, index: number, label: string, globals: Record<string, string>): Running<Built> {
    const [from] = stage.instructions;
    const ref = expandVars(stage.from, globals);
    const base = this.resolve(ref, from);
    const fs = imageFiles(base.image);
    const config = structuredClone(base.image.config);
    const setting: Setting = { config };
    const built: Built = { image: { ...base.image, config }, fs, key: `${base.key}/${JSON.stringify(config)}`, history: [...base.history] };
    applyChanges(fs, layerOf(base.image, base.fs));

    // What the base asks of the images built on it goes first.
    const triggers = (config.onbuild ?? []).map((text): Instruction => ({ ...parseLine(text), docs: [], line: from.line, end: from.end }));
    delete config.onbuild;
    const steps = [...triggers, ...stage.instructions.slice(1)];

    const args: Record<string, string> = {};
    const env = () => Object.fromEntries(config.env.map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
    const vars = () => ({ ...args, ...env() });
    const total = steps.filter((x) => STEPS.has(x.name)).length + 1;
    let step = 1;
    const fresh = this.options.noCache === true || this.options.noCache.includes(stage.name ?? String(index));
    let cached = !fresh;
    const { repository, tag } = parseRef(ref);
    this.progress.did(`[${label}1/${total}] FROM ${ref === "scratch" || this.done.has(ref.toLowerCase()) ? ref : `${fullName(repository)}:${tag}@${digestOf(splitName(repository).path, tag)}`}`);

    for (const x of steps) {
      const now = new Date().toISOString();
      const record = (command: string, size = 0) => built.history.push({ command, size, created: now, comment: "buildkit.dockerfile.v0" });
      if (!STEPS.has(x.name)) {
        if (x.name === "ARG") {
          for (const [name, value] of x.args.includes("=") ? assignments(this.replace(x, x.args, vars())) : words(x.args).map((n): [string, undefined] => [n, undefined])) {
            this.used.add(name);
            const given = this.options.args[name] ?? value ?? (Object.hasOwn(globals, name) ? globals[name] : undefined);
            if (given !== undefined) args[name] = given;
            record(`ARG ${name}${given === undefined ? "" : `=${given}`}`);
          }
          continue;
        }
        const value = ["CMD", "ENTRYPOINT", "SHELL", "HEALTHCHECK", "ONBUILD"].includes(x.name) ? x.args : this.replace(x, x.args, vars());
        this.set(setting, x, value);
        built.key = stableId(`${built.key}/${x.name} ${value} ${JSON.stringify(x.flags)}`);
        record(settingText(x, value, config));
        continue;
      }

      const value = x.name === "RUN" ? x.args : this.replace(x, x.args, vars());
      const first = x.docs[0]?.content.split("\n")[0];
      const title = `[${label}${++step}/${total}] ${x.source}${first === undefined ? "" : ` (${first}${x.docs[0].content.split("\n").length > 2 ? "..." : ""})`}`;
      const other = x.flags.from ? this.other(x, vars()) : undefined;
      const origin = other ? new BuildContext(other.fs, "") : this.context;
      const inputs = x.name === "COPY" || x.name === "ADD" ? this.sources(x, value, origin, title, other === undefined) : undefined;
      if (inputs && !other && inputs.paths.length > 0) this.sendContext();
      built.key = stableId([built.key, x.source, value, JSON.stringify(x.docs), JSON.stringify(vars()), config.user, config.workdir, other?.key ?? "", inputs ? origin.fingerprint(inputs.paths) : ""].join("/"));
      const layer = cached ? this.engine.buildCache.get(built.key) : undefined;
      const ran = x.name === "RUN" ? `RUN ${Object.keys(args).length > 0 ? `|${Object.keys(args).length} ${Object.entries(args).map(([k, v]) => `${k}=${v}`).join(" ")} ` : ""}${commandForm(x.args, config.shell).join(" ")} # buildkit` : x.name === "WORKDIR" ? "" : `${x.name} ${value} # buildkit`;
      const written = this.progress.start(title);
      if (layer) {
        applyChanges(fs, layer.changes);
        if (x.name === "WORKDIR") config.workdir = layer.workdir!;
        Object.assign(layer, { used: Date.now(), uses: (layer.uses ?? 1) + 1 } satisfies Partial<CachedStep>);
        this.progress.end(written, "cached");
        record(ran || `WORKDIR ${config.workdir}`, layer.size);
        continue;
      }
      cached = false;
      const before = layerOf(built.image, fs);
      if (x.name === "WORKDIR") {
        config.workdir = value.startsWith("/") ? value.replace(/(.)\/+$/, "$1") : `${config.workdir === "/" ? "" : config.workdir}/${value.replace(/^\.\//, "")}`;
        if (!value.startsWith("/") && !base.image.config.workdir && !steps.slice(0, steps.indexOf(x)).some((s) => s.name === "WORKDIR")) this.warnings.push({ rule: "WorkdirRelativePath", text: `Relative workdir "${value}" can have unexpected results if the base image changes`, line: x.line, end: x.end });
        if (!fs.isDir(config.workdir)) makeDirectory(fs, config.workdir);
      } else if (inputs) this.copy(x, inputs, origin, fs, config.workdir || "/", written, vars());
      else yield* this.run(x, written, fs, built.image, args, env());
      this.progress.end(written);

      // What this step alone changed.
      const after = layerOf(built.image, fs);
      const changes = Object.fromEntries(Object.entries(after).filter(([path, item]) => before[path] !== item));
      for (const path of Object.keys(before)) if (before[path] && !(path in after) && !fs.exists(path)) changes[path] = null;
      const size = weigh(Object.values(changes), Object.keys(changes));
      this.engine.buildCache.set(built.key, { changes, size, workdir: config.workdir, about: title, created: Date.now(), used: Date.now(), uses: 1 });
      record(ran || `WORKDIR ${config.workdir}`, size);
    }
    built.image.changes = layerOf(built.image, fs);
    if (setting.author) built.image.author = setting.author;
    if (stage.name) this.done.set(stage.name.toLowerCase(), built);
    this.done.set(String(index), built);
    return built;
  }

  private set(setting: Setting, x: Instruction, value: string) {
    try {
      applyInstruction(setting, x, value);
    } catch (e) {
      if (e instanceof Mistake || e instanceof DockerError) this.parseError(x, e.message);
      throw e;
    }
  }

  /** Try every instruction on nothing, to find what is badly written before doing anything. */
  check(list: Instruction[]) {
    const setting = (): Setting => ({ config: { entrypoint: [], cmd: [], env: [], workdir: "", user: "", ports: [], volumes: [] } });
    for (const x of list) {
      if (["COPY", "ADD"].includes(x.name) && (jsonForm(x.args) ?? words(x.args)).length < 2) this.parseError(x, `${x.name} requires at least two arguments, but only one was provided. Destination could not be determined`);
      if (x.name === "FROM" && !/^\S+(\s+as\s+\S+)?$/i.test(x.args)) this.parseError(x, "FROM requires either one or three arguments");
      if (x.args.includes("$") && !["HEALTHCHECK", "SHELL"].includes(x.name)) continue;
      this.set(setting(), x, x.args);
    }
  }

  /** The stage or image of COPY --from. */
  private other(x: Instruction, vars: Record<string, string>): Built {
    return this.resolve(this.replace(x, x.flags.from, vars), x);
  }

  /** The first COPY sends the files of the folder. */
  private sendContext() {
    if (this.contextSent) return;
    this.contextSent = true;
    const size = this.context.walk(this.context.children("")).reduce((n, { path, item }) => n + path.length + (item.type === "file" ? item.size : 0), 0);
    this.progress.did("[internal] load build context", `transferring context: ${formatSize(size)}`);
  }

  private sources(x: Instruction, value: string, from: BuildContext, title: string, own: boolean): { paths: string[]; target: string; urls: string[] } {
    const list = (jsonForm(value) ?? words(value)).filter((w) => !/^<<-?["']?[\w.-]+["']?$/.test(w));
    const target = list[list.length - 1];
    const urls = x.name === "ADD" ? list.slice(0, -1).filter((s) => /^https?:\/\//.test(s)) : [];
    if (x.name === "ADD" && list.some((s) => /\.git(#|$)|^git@/.test(s))) notSimulated("ADD of a git repository");
    const paths = list.slice(0, -1).filter((s) => !urls.includes(s)).flatMap((s) => {
      const found = from.match(s);
      if (found.length > 0) return found;
      if (own) this.sendContext();
      if (own && from.ignored(s)) this.warnings.push({ rule: "CopyIgnoredFile", text: `Attempting to ${x.name === "ADD" ? "Add" : "Copy"} file "${s}" that is excluded by .dockerignore`, line: x.line, end: x.end });
      const step = this.progress.start(title);
      return this.broken(step, x, `failed to compute cache key: failed to calculate checksum of ref ${newId().slice(0, 25)}::${newId().slice(0, 25)}: "/${s.replace(/^(\.{0,2}\/)+/, "")}": not found`);
    });
    return { paths, target, urls };
  }

  private copy(x: Instruction, { paths, target, urls }: { paths: string[]; target: string; urls: string[] }, from: BuildContext, fs: MountedFileSystem, workdir: string, step: BuildStep, vars: Record<string, string>) {
    const to = target.startsWith("/") ? target : `${workdir === "/" ? "" : workdir}/${target.replace(/^\.\/?/, "")}`;
    const clean = to.replace(/(.)\/+$/, "$1");
    const inside = clean === "/" ? "" : clean;
    const intoDirectory = target.endsWith("/") || target === "." || paths.length + urls.length + x.docs.length > 1 || fs.isDir(clean);
    const [user, group = user] = (x.flags.chown ?? "root:root").split(":").map((id) => this.owner(fs, id, x, step));
    const mode = x.flags.chmod;
    if (mode !== undefined && !/^[0-7]{3,4}$/.test(mode)) this.broken(step, x, `invalid chmod parameter: '${mode}'. it should be octal string and between 0 and 07777`);
    const place = (path: string, item: FileSystemItem) => {
      const parent = path.slice(0, path.lastIndexOf("/")) || "/";
      if (!fs.isDir(parent)) makeDirectory(fs, parent);
      if (item.type === "directory" && fs.isDir(path)) return;
      fs.put(path, { ...item, owner: user, group, permissions: mode ? modeOf(mode, item.type === "directory") : item.permissions, modified: item.modified });
    };
    const copyTree = (path: string, dest: string) => {
      const item = from.get(path)!;
      if (path !== "" || !fs.isDir(dest)) place(dest, item);
      if (item.type === "directory") for (const child of from.children(path)) copyTree(child, `${dest === "/" ? "" : dest}/${child.split("/").pop()}`);
    };
    for (const p of paths) {
      const item = from.get(p, true);
      if (!item) return void this.broken(step, x, `failed to compute cache key: failed to calculate checksum of ref ${newId().slice(0, 25)}::${newId().slice(0, 25)}: "/${p}": not found`);
      if (x.flags.parents === "true") {
        copyTree(p, `${inside}/${p}`);
        continue;
      }
      if (item.type === "directory") {
        // A directory gives what it has inside, not itself.
        if (!fs.isDir(clean)) {
          makeDirectory(fs, clean);
          fs.chown(clean, user, group);
        }
        for (const child of from.children(p)) copyTree(child, `${inside}/${child.split("/").pop()}`);
        continue;
      }
      const entries = x.name === "ADD" ? unpackTar(gunzip(item.content ?? "") ?? item.content ?? "") : null;
      if (entries) {
        for (const e of entries) place(`${inside}/${e.path.replace(/\/$/, "")}`, { ...item, type: e.path.endsWith("/") ? "directory" : e.target !== undefined ? "link" : "file", target: e.target, content: e.content, permissions: e.permissions, size: e.content?.length ?? 0 });
        continue;
      }
      place(intoDirectory ? `${inside}/${p.split("/").pop()}` : clean, item);
    }
    for (const doc of x.docs) place(intoDirectory ? `${inside}/${doc.name}` : clean, newFile(doc.name, doc.expand ? this.replace(x, doc.content, vars) : doc.content, "root"));
    for (const url of urls) {
      const u = parseUrl(url)!;
      const res = this.client.session.request(u);
      if ("error" in res || res.status >= 400) this.broken(step, x, `failed to load cache key: invalid response status ${"error" in res ? 404 : res.status}`);
      else place(intoDirectory ? `${inside}/${u.path.split("?")[0].split("/").pop() || "index.html"}` : clean, newFile("", res.body, "root", "-rw-------"));
    }
  }

  private owner(fs: MountedFileSystem, id: string, x: Instruction, step: BuildStep): string {
    const rows = (fs.getItem("/etc/passwd")?.content ?? "").split("\n").map((l) => l.split(":"));
    if (/^\d+$/.test(id)) return rows.find((r) => r[2] === id)?.[0] ?? id;
    const groups = (fs.getItem("/etc/group")?.content ?? "").split("\n").map((l) => l.split(":")[0]);
    if (rows.some((r) => r[0] === id) || groups.includes(id) || id === "root") return id;
    return this.broken(step, x, `unable to convert uid/gid chown string to host mapping: can't find uid for user ${id}: no such user: ${id}`);
  }

  /** What RUN --mount=... asks for, and the variables that come from secrets. */
  private mountsOf(x: Instruction, workdir: string, vars: Record<string, string>, step: BuildStep): { mounts: RunMount[]; env: Record<string, string> } {
    const mounts: RunMount[] = [];
    const env: Record<string, string> = {};
    for (const spec of x.mounts) {
      const given: Record<string, string> = {};
      for (const field of this.replace(x, spec, vars).split(",")) {
        const [key, value = "true"] = field.split(/=(.*)/s);
        if (!MOUNT_KEYS.has(key.toLowerCase())) this.parseError(x, field.includes("=") ? `unexpected key '${key}' in '${field}'` : `invalid field '${field}' must be a key=value pair`);
        given[key.toLowerCase()] = value;
      }
      const type = given.type ?? "bind";
      const target = given.target ?? given.dst ?? given.destination;
      const at = target === undefined ? undefined : target.startsWith("/") ? target.replace(/(.)\/+$/, "$1") : `${workdir === "/" ? "" : workdir}/${target.replace(/^\.\//, "")}`;
      if (["cache", "tmpfs", "bind"].includes(type) && !at) this.parseError(x, `invalid mount target "": ${type} mount requires a target`);
      const memory = (content?: string) => {
        const files = new VirtualFileSystem({ "/": [] });
        files.put("/m", content === undefined ? newDirectory("", "drwxrwxrwt", "root") : newFile("", content, "root", "-r--------"));
        return files;
      };
      if (type === "ssh") notSimulated("RUN --mount=type=ssh");
      else if (type === "tmpfs") mounts.push({ at: at!, source: "/m", from: memory() });
      else if (type === "cache") {
        const id = given.id ?? at!;
        if (!this.engine.buildMounts.has(id)) this.engine.buildMounts.set(id, memory());
        mounts.push({ at: at!, source: "/m", from: this.engine.buildMounts.get(id)! });
      } else if (type === "secret") {
        const id = given.id ?? at?.split("/").pop() ?? this.parseError(x, "invalid secret mount: id is required");
        const value = this.options.secrets.get(id);
        if (value === undefined) {
          if (given.required === "true") this.broken(step, x, `secret ${id}: not found`);
          continue;
        }
        if (given.env) env[given.env] = value;
        if (!given.env || at) mounts.push({ at: at ?? `/run/secrets/${id}`, source: "/m", from: memory(value), readOnly: true });
      } else if (type === "bind") {
        const other = given.from ? this.resolve(given.from, x) : undefined;
        if (!other) this.sendContext();
        const source = `${other ? "" : this.context.root}/${(given.source ?? given.src ?? "").replace(/^\.?\//, "")}`.replace(/(.)\/+$/, "$1");
        const from = other ? other.fs : this.context.files;
        if (!from.exists(source)) this.broken(step, x, `failed to compute cache key: failed to calculate checksum of ref ${newId().slice(0, 25)}::${newId().slice(0, 25)}: "/${(given.source ?? given.src ?? "").replace(/^\//, "")}": not found`);
        if (given.rw === "true" || given.readwrite === "true") {
          // What it writes there is thrown away.
          const copy = new VirtualFileSystem({ "/": [] });
          transfer(from, source, copy, "/m");
          mounts.push({ at: at!, source: "/m", from: copy });
        } else mounts.push({ at: at!, source, from, readOnly: true });
      } else this.parseError(x, `unsupported mount type "${type}"`);
    }
    return { mounts, env };
  }

  private *run(x: Instruction, step: BuildStep, fs: MountedFileSystem, image: ImageDetails, args: Record<string, string>, env: Record<string, string>): Running<void> {
    const { config, spec } = image;
    const user = config.user && config.user !== "root" ? findUser(fs, config.user.split(":")[0]) ?? ROOT : ROOT;
    const [doc] = x.docs;
    const script = doc && /^<<-?["']?[\w.-]+["']?$/.test(x.args.trim());
    const lines = script ? doc.content : [x.args, ...x.docs.flatMap((d) => [d.content.replace(/\n$/, ""), d.name])].join("\n");
    const argv = doc ? [...(config.shell ?? ["/bin/sh", "-c"]), lines] : commandForm(x.args, config.shell);
    const cwd = config.workdir || "/";
    if (!fs.isDir(cwd)) makeDirectory(fs, cwd);
    const { mounts, env: secrets } = this.mountsOf(x, cwd, { ...args, ...env }, step);
    /** Places that only exist for the mounts: they go with them. */
    const made = mounts.map((m) => {
      const parts = m.at.split("/").slice(1);
      return parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`).find((p) => !fs.exists(p));
    });
    mounts.forEach((m) => fs.mount(m));

    const network = networkFor(this.engine, "");
    const offline = this.options.offline || x.flags.network === "none";
    const session = new ContainerSession(fs, {
      argv, user, cwd, machine: new Machine(true), os: spec.os, ports: [],
      env: { ...args, ...env, ...secrets, HOSTNAME: "buildkitsandbox", HOME: user.home },
      network: offline ? { ...network, isOffline: () => true, lookup: () => null, request: () => ({ error: "dns" }) } : network,
    });
    const live = this.client.io.interpreter.isLive(this.client.io, true);
    session.interactive = live;
    // Errors and output together, as they came.
    const log = { write: (line: Parameters<typeof textOf>[0]) => this.progress.write(step, textOf(line)) };
    const io: IO = { in: new Input(""), out: log, err: log };
    const shell = new Interpreter(session, nowhere);
    let code = 0;
    try {
      const problem = cannotStart(session, argv);
      if (problem) {
        this.progress.write(step, `runc run failed: unable to start container process: ${problem.reason}\n`);
        code = problem.code;
      } else {
        const body = shell.isolated(() => shell.call(argv, io, { functions: false }), io);
        for (let r = body.next(); ; r = body.next(null)) {
          if (r.done) {
            code = r.value as number;
            break;
          }
          const wait = waitOf(r.value as Pause);
          if (wait !== undefined && wait >= FOREVER) this.client.io.write([note("(this RUN starts something that never ends, and the build waits for it: servers go in CMD. Ctrl+C stops it)")]);
          if (!live && wait !== undefined && wait >= FOREVER) fail("");
          if (wait === undefined || !live) continue;
          const until = Date.now() + wait;
          do {
            this.progress.draw(this.client.session.size.rows ?? 24);
            yield { wait: Math.min(Math.max(0, until - Date.now()), 1000) };
          } while (Date.now() < until);
        }
      }
    } finally {
      session.close();
      mounts.forEach((m) => fs.unmount(m.at));
      for (const path of made) if (path) fs.remove(path, true);
    }
    if (code !== 0) this.broken(step, x, `process "${argv.join(" ")}" did not complete successfully: exit code: ${code}`);
  }
}

const makeDirectory = (fs: VirtualFileSystem, path: string) => {
  path.split("/").slice(1).forEach((_, i, parts) => {
    const dir = `/${parts.slice(0, i + 1).join("/")}`;
    if (!fs.isDir(dir)) fs.put(dir, newDirectory("", "drwxr-xr-x", "root"));
  });
};

const modeOf = (octal: string, directory = false) => (directory ? "d" : "-") + octal.slice(-3).split("").map((d) => ["r", "w", "x"].map((c, i) => (Number(d) & (4 >> i) ? c : "-")).join("")).join("");

/** A dangling image: what is left when its name moves to a newer build. */
const orphan = (engine: DockerEngine, repository: string, tagName: string) => {
  engine.setImages(engine.images.map((i) => (i.repository === repository && i.tag === tagName ? { ...i, repository: "<none>", tag: "<none>" } : i)));
};

const readDockerfile = (session: ShellSession, io: Client["io"], path: string, file: string | undefined): { text: string; name: string; at?: string } => {
  if (path === "-" || file === "-") return { text: io.in?.rest() ?? "", name: "Dockerfile" };
  const name = file ?? "Dockerfile";
  const at = file === undefined ? `${path}/Dockerfile` : file;
  const read = session.readForRedirect(at);
  if ("error" in read) return fail(`ERROR: failed to solve: failed to read dockerfile: open ${name.split("/").pop()}: no such file or directory`);
  return { text: read.content, name: name.split("/").pop()!, at };
};

/** --secret id=token,src=file or id=token,env=NAME. */
const readSecrets = (specs: string[], session: ShellSession): Map<string, string> => {
  const secrets = new Map<string, string>();
  for (const spec of specs) {
    const given = Object.fromEntries(spec.split(",").map((f) => f.split(/=(.*)/s)));
    const { id = fail(`ERROR: invalid secret: missing id in ${spec}`), src, source, env } = given;
    const file = src ?? source ?? (env === undefined && session.envVars[id] === undefined ? id : undefined);
    if (file === undefined) {
      const name = env ?? id;
      if (session.envVars[name] !== undefined) secrets.set(id, session.envVars[name]);
      continue;
    }
    const text = session.readForRedirect(file);
    if ("error" in text) fail(`ERROR: failed to stat ${file}: stat ${file}: ${text.error.toLowerCase()}`);
    else secrets.set(id, text.content);
  }
  return secrets;
};

interface Output {
  type: "local" | "tar";
  dest: string;
}

/** -o out, -o type=local,dest=out, --push. undefined: it becomes an image. */
const readOutput = (specs: string[]): { files?: Output; push: boolean } => {
  let push = false;
  let files: Output | undefined;
  for (const spec of specs) {
    const given: Record<string, string> = spec.includes("=") ? Object.fromEntries(spec.split(",").map((f) => f.split(/=(.*)/s))) : { type: "local", dest: spec };
    if (given.type === "registry" || given.push === "true") push = true;
    else if (given.type === "local" || given.type === "tar") files = { type: given.type, dest: given.dest ?? fail(`ERROR: dest is required for ${given.type} exporter`) };
    else if (!["docker", "image"].includes(given.type)) notSimulated(`the output type ${given.type} of docker build`);
  }
  return { files, push };
};

export const build: DockerCommandFunction = function* (args, engine, client) {
  const { session, io } = client;
  const o = readOptions("build", args);
  requireArgs("build", o.positional, 1, "docker buildx build [OPTIONS] PATH | URL | -", true);
  const [path] = o.positional;
  if (/^(https?|git|ssh):\/\/|^git@|^github\.com\//.test(path)) notSimulated("building from a repository on the internet");
  if (path !== "-" && !session.isDirectory(path)) fail(`ERROR: unable to prepare context: path "${path}" not found`);
  const names = o.all("-t", "--tag").map(parseRef);
  const bad = names.find((n) => !/^[a-z0-9]([a-z0-9._:/-]*[a-z0-9])?$/.test(n.repository));
  if (bad) fail(`ERROR: invalid tag "${refString(bad)}": ${/[A-Z]/.test(bad.repository) ? "repository name must be lowercase" : "invalid reference format"}`);
  const platforms = o.all("--platform").flatMap((p) => p.split(","));
  if (platforms.length > 1) fail("ERROR: Multi-platform build is not supported for the docker driver.\nSwitch to a different driver, or turn on the containerd image store, and try again.\nLearn more at https://docs.docker.com/go/build-multi-platform/");
  const platform = platforms[0] && (platformOf(platforms[0]) ?? fail(`ERROR: failed to solve: "${platforms[0]}": unknown operating system or architecture: invalid argument`));
  const mode = o.get("--progress") ?? "auto";
  if (!["auto", "plain", "tty"].includes(mode)) fail(mode === "rawjson" ? "" : `ERROR: invalid progress mode ${mode}`, mode === "rawjson" ? "(--progress=rawjson is not simulated here)" : undefined);
  const call = o.has("--check") ? "check" : o.get("--call") ?? "build";
  if (!["build", "check"].includes(call)) notSimulated(`--call=${call} of docker build`);
  if (o.get("--provenance") !== undefined && o.get("--provenance") !== "false") notSimulated("--provenance of docker build");
  const secrets = readSecrets(o.all("--secret"), session);
  const { files, push } = readOutput([...o.all("-o", "--output"), ...(o.has("--push") ? ["type=registry"] : [])]);

  const { text, name, at } = readDockerfile(session, io, path, o.get("-f", "--file"));
  const quiet = o.has("-q", "--quiet") || call === "check";
  // In a pipe or a file there is no place to draw over.
  const screen = io.interpreter.screen;
  const onScreen = screen instanceof Screen && io.err === screen.stderr;
  const shown: ProgressMode = quiet ? "quiet" : mode === "plain" || (mode === "auto" && !onScreen) ? "plain" : "tty";
  const progress = new Progress(io, shown, session.columns ?? 100);
  progress.did(`[internal] load build definition from ${name}`, `transferring dockerfile: ${text.length}B`);

  const root = path === "-" ? "/nonexistent" : session.resolvePath(path);
  const ignore = (at && session.vfs.getItem(`${session.resolvePath(at)}.dockerignore`)?.content) ?? session.vfs.getItem(`${root}/.dockerignore`)?.content;
  const context = new BuildContext(session.vfs, root, ignore);
  const given = Object.fromEntries(o.all("--build-arg").map((a) => [a.split("=")[0], a.includes("=") ? a.slice(a.indexOf("=") + 1) : session.envVars[a] ?? ""]));
  const builder = new Builder(engine, client, context, text, name, progress, {
    args: given,
    noCache: o.has("--no-cache") || o.all("--no-cache-filter").flatMap((s) => s.split(",")),
    secrets,
    offline: o.get("--network") === "none",
    platform,
  });

  let result: Built | undefined;
  let warnings: Warning[] = [];
  try {
    const list = parseDockerfile(text, name);
    warnings = lintDockerfile(list, text);
    builder.check(list);
    const { stages, globals } = splitStages(list);
    const own = platform ?? "linux/amd64";
    const global: Record<string, string> = { TARGETPLATFORM: own, TARGETOS: "linux", TARGETARCH: own.split("/")[1], TARGETVARIANT: "", BUILDPLATFORM: "linux/amd64", BUILDOS: "linux", BUILDARCH: "amd64", BUILDVARIANT: "" };
    for (const g of globals) {
      const [key, value] = assignments(g.args.includes("=") ? g.args : `${g.args}=`)[0];
      builder.used.add(key);
      const chosen = given[key] ?? (g.args.includes("=") ? expandVars(value, global) : undefined);
      if (chosen !== undefined) global[key] = chosen;
    }
    if (call === "check") {
      io.write([out(checkText(warnings, text, name))]);
      return warnings.length > 0 ? 1 : 0;
    }

    const target = o.get("--target");
    const last = target === undefined ? stages.length - 1 : stages.findIndex((s, i) => s.name?.toLowerCase() === target.toLowerCase() || String(i) === target);
    if (last < 0) fail(`ERROR: failed to solve: target stage "${target}" could not be found`);
    // Only the stages the last one needs are built.
    const needed = new Set<number>([last]);
    const refsOf = (s: Stage) => [expandVars(s.from, global), ...s.instructions.flatMap((x) => [x.flags.from, ...x.mounts.map((m) => m.match(/(?:^|,)from=([^,]+)/)?.[1])])].filter((r): r is string => !!r);
    const isStage = (ref: string, before: number) => stages.findIndex((s, i) => i < before && (s.name?.toLowerCase() === ref.toLowerCase() || String(i) === ref));
    for (let i = last; i >= 0; i--) if (needed.has(i)) for (const ref of refsOf(stages[i])) if (isStage(ref, i) >= 0) needed.add(isStage(ref, i));
    const order = [...needed].sort((a, b) => a - b);

    for (const i of order) {
      const ref = expandVars(stages[i].from, global, (v) => warnings.push({ rule: "UndefinedArgInFrom", text: `FROM argument '${v}' is not declared`, line: stages[i].instructions[0].line, end: stages[i].instructions[0].end }));
      if (isStage(ref, i) < 0) builder.resolve(ref, stages[i].instructions[0]);
    }
    progress.did("[internal] load .dockerignore", `transferring context: ${ignore === undefined ? 2 : ignore.length}B`);
    for (const i of order) result = yield* builder.stage(stages[i], i, stages[i].name ? `${stages[i].name} ` : stages.length > 1 ? `stage-${i} ` : "", global);
  } catch (e) {
    progress.finish();
    if (e instanceof Interrupt) io.write([err("ERROR: failed to solve: Canceled: context canceled")]);
    const all = [...warnings, ...builder.warnings];
    if (e instanceof DockerError && all.length > 0 && !quiet) throw new DockerError(`${warningText(all)}\n${e.message}`, e.note, e.code);
    throw e;
  }
  const unused = Object.keys(given).filter((k) => !builder.used.has(k) && !/^(https?|ftp|no|all)_proxy$/i.test(k));
  warnings = [...[...warnings, ...builder.warnings].sort((a, b) => a.line - b.line), ...(unused.length > 0 ? [{ rule: "", text: `One or more build-args [${unused.join(" ")}] were not consumed`, line: 0, end: 0 }] : [])];
  const { image, fs, history } = result!;
  const labels = readLabels(o.all("--label"));
  if (Object.keys(labels).length > 0) image.config.labels = { ...image.config.labels, ...labels };

  if (files) {
    progress.did(files.type === "local" ? "exporting to client directory" : "exporting to client tarball", files.type === "local" ? `copying files ${formatSize(new BuildContext(fs, "").walk(fs.list("/").map((i) => i.name)).reduce((n, { item }) => n + (item.type === "file" ? item.size : 0), 0))}` : "sending tarball");
    progress.finish();
    writeFiles(files, fs, session);
    if (!quiet && warnings.length > 0) io.write([out(warningText(warnings))]);
    return 0;
  }

  const id = `sha256:${stableId(result!.key + JSON.stringify(image.config) + (platform ?? ""))}`;
  const before = engine.images.find((i) => i.id === id);
  const size = formatSize(history.reduce((n, h) => n + h.size, 0));
  for (const n of names) if (!engine.images.some((i) => i.id === id && i.repository === n.repository && i.tag === n.tag)) orphan(engine, n.repository, n.tag);
  const made: DockerImage[] = (names.length > 0 ? names : [{ repository: "<none>", tag: "<none>" }])
    .filter((n) => !engine.images.some((i) => i.id === id && (n.repository === "<none>" || (i.repository === n.repository && i.tag === n.tag))))
    .map((n) => ({ id, ...n, size, created: before?.created ?? new Date().toISOString() }));
  engine.setImages([...engine.images.filter((i) => !(i.id === id && i.repository === "<none>" && names.length > 0)), ...made]);
  const foreign = platform && platform !== "linux/amd64" ? platform : undefined;
  engine.contents = { ...engine.contents, [id]: { base: image.base, tag: image.tag, os: image.os, changes: image.changes, config: image.config, history, author: image.author, ...(foreign && { platform: foreign }) } };
  for (const n of names) emit(engine, "image", "tag", id, { name: refString(n) });

  const iidfile = o.get("--iidfile");
  if (iidfile && !session.createFile(iidfile, id)) fail(`ERROR: open ${iidfile}: ${session.problem.toLowerCase()}`);
  const full = names.map((n) => `${fullName(n.repository)}:${n.tag}`);
  const step = progress.start("exporting to image");
  step.details = ["exporting layers", `writing image ${id}`, ...full.map((n) => `naming to ${n}`)];
  try {
    if (push) for (const n of names) pushImage(engine, engine.images.find((i) => i.id === id && i.repository === n.repository && i.tag === n.tag)!);
    if (push) step.details.push(...full.map((n) => `pushing ${n} with docker`));
  } catch (e) {
    if (!(e instanceof DockerError)) throw e;
    progress.end(step, "error", e.message);
    progress.finish();
    fail(`------\n > exporting to image:\n------\nERROR: failed to solve: failed to push ${refString(names[0])}: ${e.message}`, e.note);
  }
  progress.end(step);
  progress.finish();
  if (quiet) io.write([out(id)]);
  else if (warnings.length > 0) io.write([out(warningText(warnings))]);
  if (names.length === 0 && !quiet && !iidfile) io.write([note("(this image has no name: use -t NAME to give it one)")]);
  return 0;
};

/** What `docker build --check` says. */
const checkText = (warnings: Warning[], text: string, file: string): string => {
  if (warnings.length === 0) return "Check complete, no warnings found.";
  const each = warnings.map((w) => `WARNING: ${w.rule} - ${ruleUrl(w.rule)}\n${w.text}\n${excerpt(text, file, w.line, w.end)}\n`);
  return `${each.join("\n")}\nCheck complete, ${warnings.length} warning${warnings.length === 1 ? " has" : "s have"} been found!`;
};

/** Leave the files of the last stage in the computer, instead of an image. */
const writeFiles = ({ type, dest }: Output, fs: MountedFileSystem, session: ShellSession) => {
  if (type === "tar") {
    if (!session.createFile(dest, packTar(entriesOf(fs.own())))) fail(`ERROR: open ${dest}: ${session.problem.toLowerCase()}`);
    return;
  }
  const at = session.resolvePath(dest);
  if (!session.isDirectory(dest) && !session.createDirectory(dest, true)) fail(`ERROR: mkdir ${dest}: ${session.problem.toLowerCase()}`);
  for (const item of fs.list("/")) {
    transfer(fs, `/${item.name}`, session.vfs, `${at}/${item.name}`);
    session.takeOver(`${at}/${item.name}`);
  }
};
