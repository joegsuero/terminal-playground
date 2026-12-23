/** `docker build`: runs a Dockerfile, step by step, and keeps the files it leaves. */
import { ROOT, findUser } from "@/lib/access";
import { unpackTar, gunzip } from "@/lib/archive";
import { ContainerSession } from "@/lib/ContainerSession";
import type { BuildLayer, DockerEngine } from "@/lib/DockerEngine";
import { applyChanges } from "@/lib/fsChanges";
import { globRegex, hasGlob } from "@/lib/glob";
import { Interpreter } from "@/lib/interpreter";
import { Machine } from "@/lib/machine";
import type { MountedFileSystem } from "@/lib/mounts";
import { Capture, Input, IO, nowhere, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { BINARY, FileSystemItem, newDirectory, VirtualFileSystem } from "@/lib/vfs";
import { parseUrl } from "@/lib/web";
import type { DockerImage } from "@/types/types";
import { info, note, out } from "@/commands/linux/util";
import { catalogDetails, detailsOf, ImageDetails, imageFiles, layerOf } from "./files";
import { assignments, commandForm, excerpt, expandVars, Instruction, parseDockerfile, words } from "./dockerfile";
import { networkFor } from "./net";
import { Client, DockerCommandFunction, fail, findImage, formatSize, newId, parseOptions, parseRef, parseSize, pruneCommand, refString, requireArgs, stableId } from "./util";

/** Instructions that make a layer, and so show up as a step. */
const STEPS = new Set(["RUN", "COPY", "ADD", "WORKDIR"]);

interface Stage {
  name: string;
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
      stages.push({ from, name: as?.toLowerCase() === "as" ? name : `stage-${stages.length}`, instructions: [x] });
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

/** The files of the context, without what .dockerignore leaves out. */
class Context {
  private ignored: { regex: RegExp; keep: boolean }[];
  constructor(
    private readonly files: VirtualFileSystem,
    private readonly root: string
  ) {
    const text = files.getItem(`${root}/.dockerignore`)?.content ?? "";
    this.ignored = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => {
      const keep = l.startsWith("!");
      const pattern = l.replace(/^!/, "").replace(/^\.?\//, "").replace(/\/$/, "");
      const source = pattern.split("**/").map((p) => globRegex(p).source.replace(/^\^|\$$/g, "")).join("(?:.*/)?");
      return { regex: new RegExp(`^${source}(?:/.*)?$`), keep };
    });
  }

  private hidden(path: string): boolean {
    let hidden = false;
    for (const { regex, keep } of this.ignored) if (regex.test(path)) hidden = !keep;
    return hidden;
  }

  /** What a COPY source matches: paths inside the context. */
  match(pattern: string): string[] {
    const clean = pattern.replace(/^(\.?\/)+/, "").replace(/\/+$/, "").replace(/^\.$/, "");
    if (!hasGlob(clean)) return clean === "" || (this.files.exists(`${this.root}/${clean}`) && !this.hidden(clean)) ? [clean] : [];
    let found = [""];
    for (const part of clean.split("/")) {
      const regex = globRegex(part);
      found = found.flatMap((dir) => this.files.list(`${this.root}${dir && `/${dir}`}`).filter((i) => regex.test(i.name)).map((i) => (dir ? `${dir}/${i.name}` : i.name)));
    }
    return found.filter((p) => !this.hidden(p)).sort();
  }

  /** @param follow what a link leads to: for the names COPY gives, not for what is inside them. */
  get(path: string, follow = false): FileSystemItem | null {
    if (path === "") return newDirectory("");
    const item = this.files.getItem(`${this.root}/${path}`);
    return item?.type === "link" && follow ? this.files.stat(`${this.root}/${path}`) : item;
  }

  children(path: string): string[] {
    return this.files.list(`${this.root}${path && `/${path}`}`).map((i) => (path ? `${path}/${i.name}` : i.name)).filter((p) => !this.hidden(p));
  }

  /** Changes when any of these files does. */
  fingerprint(paths: string[]): string {
    return paths.map((p) => {
      const item = this.get(p);
      if (item?.type === "directory") return `${p}/${this.fingerprint(this.children(p))}`;
      return `${p}:${item?.permissions}:${item?.content ?? item?.target}`;
    }).join("|");
  }
}

class Builder {
  /** Stages already built, by name and by number. */
  private readonly done = new Map<string, Built>();
  constructor(
    private readonly engine: DockerEngine,
    private readonly client: Client,
    private readonly context: Context,
    private readonly text: string,
    private readonly file: string,
    private readonly options: { args: Record<string, string>; noCache: boolean; quiet: boolean }
  ) {}

  private say(line: string) {
    if (!this.options.quiet) this.client.io.write([info(line)]);
  }

  /** The image a stage starts from: another stage, a local image, or one of Docker Hub. */
  private source(ref: string, line: number): Built {
    const stage = this.done.get(ref);
    if (stage) return stage;
    const { repository, tag } = parseRef(ref);
    const local = findImage(this.engine, ref);
    const image = ref === "scratch" ? catalogDetails("scratch", "latest") : local ? detailsOf(this.engine, local.id, ref) : catalogDetails(repository, tag);
    if (!image) {
      const full = `docker.io/${repository.includes("/") ? "" : "library/"}${repository}:${tag}`;
      return fail(`${excerpt(this.text, this.file, line)}\nERROR: failed to solve: ${ref}: failed to resolve source metadata for ${full}: pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed`);
    }
    if (ref !== "scratch") this.say(` => [internal] load metadata for docker.io/${repository.includes("/") ? "" : "library/"}${repository}:${tag}`);
    return { image, fs: imageFiles(image), key: local?.id ?? ref, history: image.history ?? [{ command: `(base image ${ref})`, size: parseSize(image.spec.size) }] };
  }

  *stage(stage: Stage, index: number, label: string, globals: Record<string, string>): Running<Built> {
    const [from] = stage.instructions;
    const ref = expandVars(stage.from, globals);
    const base = this.source(ref, from.line);
    const fs = imageFiles(base.image);
    const config = structuredClone(base.image.config);
    const built: Built = { image: { ...base.image, config }, fs, key: `${base.key}/${JSON.stringify(config)}`, history: [...base.history] };
    applyChanges(fs, layerOf(base.image, base.fs));

    const args: Record<string, string> = {};
    const env = () => Object.fromEntries(config.env.map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
    const vars = () => ({ ...args, ...env() });
    const total = stage.instructions.filter((x) => STEPS.has(x.name)).length + 1;
    let step = 1;
    let cached = !this.options.noCache;
    this.say(` => [${label}1/${total}] FROM ${ref === "scratch" || this.done.has(ref) ? ref : `docker.io/${ref.includes("/") ? "" : "library/"}${ref.includes(":") ? ref : `${ref}:latest`}`}`);

    for (const x of stage.instructions.slice(1)) {
      const value = x.name === "RUN" ? x.args : expandVars(x.args, vars());
      const record = (size = 0) => built.history.push({ command: x.name === "RUN" ? `RUN /bin/sh -c ${x.args}` : x.source, size });
      if (!STEPS.has(x.name)) {
        this.configure(x, value, config, args, globals);
        built.key = stableId(`${built.key}/${x.name} ${value}`);
        if (x.name !== "ARG") record();
        continue;
      }

      const title = `[${label}${++step}/${total}] ${x.source}`;
      const other = x.flags.from ? this.other(x) : undefined;
      const origin = other ? new Context(other.fs, "") : this.context;
      const inputs = x.name === "COPY" || x.name === "ADD" ? this.sources(x, value, origin) : undefined;
      built.key = stableId([built.key, x.source, value, JSON.stringify(vars()), config.user, config.workdir, other?.key ?? "", inputs ? origin.fingerprint(inputs.paths) : ""].join("/"));
      const layer = cached ? this.engine.buildCache.get(built.key) : undefined;
      if (layer) {
        applyChanges(fs, layer.changes);
        if (x.name === "WORKDIR") config.workdir = layer.workdir!;
        this.say(` => CACHED ${title}`);
        record(layer.size);
        continue;
      }
      cached = false;
      const before = { ...built.image, changes: layerOf(built.image, fs) };
      if (x.name === "WORKDIR") {
        config.workdir = value.startsWith("/") ? value.replace(/(.)\/+$/, "$1") : `${config.workdir === "/" ? "" : config.workdir}/${value}`;
        if (!fs.isDir(config.workdir)) makeDirectory(fs, config.workdir);
        this.say(` => ${title}`);
      } else if (inputs) {
        this.copy(x, inputs, origin, fs, config.workdir || "/");
        this.say(` => ${title}`);
      } else yield* this.run(x, title, fs, built.image, vars());

      // What this step alone changed.
      const now = layerOf(built.image, fs);
      const changes = Object.fromEntries(Object.entries(now).filter(([path, item]) => before.changes[path] !== item));
      for (const path of Object.keys(before.changes)) if (before.changes[path] && !(path in now) && !fs.exists(path)) changes[path] = null;
      const size = weigh(Object.values(changes), Object.keys(changes));
      this.engine.buildCache.set(built.key, { changes, size, workdir: config.workdir });
      record(size);
    }
    built.image.changes = layerOf(built.image, fs);
    this.done.set(stage.name, built);
    this.done.set(String(index), built);
    return built;
  }

  /** The stage or image of COPY --from. */
  private other(x: Instruction): Built {
    const ref = x.flags.from;
    return this.done.get(ref) ?? this.source(ref, x.line);
  }

  private configure(x: Instruction, value: string, config: ImageDetails["config"], args: Record<string, string>, globals: Record<string, string>) {
    switch (x.name) {
      case "ENV":
        for (const [name, v] of assignments(value)) config.env = [...config.env.filter((e) => !e.startsWith(`${name}=`)), `${name}=${v}`];
        break;
      case "ARG": {
        const [name, byDefault] = assignments(value.includes("=") ? value : `${value}=`)[0];
        const given = this.options.args[name] ?? (byDefault || globals[name]);
        if (given !== undefined) args[name] = given;
        break;
      }
      case "EXPOSE":
        config.ports = [...new Set([...config.ports, ...value.split(" ").map((p) => parseInt(p, 10))])];
        break;
      case "CMD":
        config.cmd = commandForm(x.args);
        break;
      case "ENTRYPOINT":
        config.entrypoint = commandForm(x.args);
        // The command of the base was meant for the entrypoint of the base.
        if (!this.ownCommand.has(config)) config.cmd = [];
        break;
      case "USER":
        config.user = value;
        break;
      case "VOLUME":
        config.volumes = [...config.volumes, ...(value.startsWith("[") ? (JSON.parse(value) as string[]) : value.split(" "))];
        break;
    }
    if (x.name === "CMD") this.ownCommand.add(config);
  }
  private readonly ownCommand = new WeakSet<object>();

  private sources(x: Instruction, value: string, from: Context): { paths: string[]; target: string; urls: string[] } {
    const list = value.startsWith("[") ? (JSON.parse(value) as string[]) : words(value);
    if (list.length < 2) fail(`${excerpt(this.text, this.file, x.line)}\nERROR: failed to solve: dockerfile parse error on line ${x.line}: ${x.name} requires at least two arguments, but only one was provided. Destination could not be determined`);
    const target = list[list.length - 1];
    const urls = x.name === "ADD" ? list.slice(0, -1).filter((s) => /^https?:\/\//.test(s)) : [];
    const paths = list.slice(0, -1).filter((s) => !urls.includes(s)).flatMap((s) => {
      const found = from.match(s);
      if (found.length === 0) fail(`${excerpt(this.text, this.file, x.line)}\nERROR: failed to solve: failed to compute cache key: failed to calculate checksum of ref ${newId().slice(0, 25)}::${newId().slice(0, 25)}: "/${s.replace(/^(\.?\/)+/, "")}": not found`);
      return found;
    });
    return { paths, target, urls };
  }

  private copy(x: Instruction, { paths, target, urls }: { paths: string[]; target: string; urls: string[] }, from: Context, fs: MountedFileSystem, workdir: string) {
    const to = target.startsWith("/") ? target : `${workdir === "/" ? "" : workdir}/${target.replace(/^\.\/?/, "")}`;
    const clean = to.replace(/(.)\/+$/, "$1");
    const intoDirectory = target.endsWith("/") || target === "." || paths.length + urls.length > 1 || fs.isDir(clean);
    const [owner, group = owner] = (x.flags.chown ?? "root:root").split(":").map((id) => (/^\d+$/.test(id) ? findName(fs, id) : id));
    const place = (path: string, item: FileSystemItem) => {
      const parent = path.slice(0, path.lastIndexOf("/")) || "/";
      if (!fs.isDir(parent)) makeDirectory(fs, parent);
      if (item.type === "directory" && fs.isDir(path)) return;
      const mode = x.flags.chmod && item.type === "file" ? modeOf(x.flags.chmod) : item.permissions;
      fs.put(path, { ...item, owner, group, permissions: mode, modified: item.modified });
    };
    const copyTree = (path: string, dest: string) => {
      const item = from.get(path)!;
      if (path !== "" || !fs.isDir(dest)) place(dest, item);
      if (item.type === "directory") for (const child of from.children(path)) copyTree(child, `${dest === "/" ? "" : dest}/${child.split("/").pop()}`);
    };
    for (const p of paths) {
      const item = from.get(p, true);
      if (!item) return void fail(`${excerpt(this.text, this.file, x.line)}\nERROR: failed to solve: failed to compute cache key: "/${p}": not found`);
      if (item.type === "directory") {
        // A directory gives what it has inside, not itself.
        if (!fs.isDir(clean)) makeDirectory(fs, clean);
        for (const child of from.children(p)) copyTree(child, `${clean === "/" ? "" : clean}/${child.split("/").pop()}`);
        continue;
      }
      const entries = x.name === "ADD" ? unpackTar(gunzip(item.content ?? "") ?? item.content ?? "") : null;
      if (entries) {
        for (const e of entries) place(`${clean === "/" ? "" : clean}/${e.path.replace(/\/$/, "")}`, { ...item, type: e.path.endsWith("/") ? "directory" : "file", content: e.content, permissions: e.permissions, size: e.content?.length ?? 0 });
        continue;
      }
      place(intoDirectory ? `${clean === "/" ? "" : clean}/${p.split("/").pop()}` : clean, item);
    }
    for (const url of urls) {
      const u = parseUrl(url)!;
      const res = this.client.session.request(u);
      if ("error" in res || res.status >= 400) fail(`${excerpt(this.text, this.file, x.line)}\nERROR: failed to solve: failed to load cache key: invalid response status ${"error" in res ? 404 : res.status}`);
      else {
        const name = u.path.split("?")[0].split("/").pop() || "index.html";
        fs.writeFile(intoDirectory ? `${clean}/${name}` : clean, res.body);
      }
    }
  }

  private *run(x: Instruction, title: string, fs: MountedFileSystem, image: ImageDetails, vars: Record<string, string>): Running<void> {
    const { config, spec } = image;
    const user = config.user && config.user !== "root" ? findUser(fs, config.user.split(":")[0]) ?? ROOT : ROOT;
    const argv = commandForm(x.args);
    const cwd = config.workdir || "/";
    if (!fs.isDir(cwd)) makeDirectory(fs, cwd);
    const session = new ContainerSession(fs, { argv, user, cwd, machine: new Machine(true), os: spec.os, ports: [], env: { ...vars, HOSTNAME: "buildkitsandbox", HOME: user.home }, network: networkFor(this.engine, "") });
    session.interactive = false;
    // Errors and output together, as they came.
    const log = new Capture(nowhere);
    const io: IO = { in: new Input(""), out: log, err: log };
    const shell = new Interpreter(session, nowhere);
    let code: number;
    try {
      code = argv[0] === "/bin/sh" && !session.isProgram("sh") ? 127 : yield* shell.isolated(() => shell.call(argv, io, { functions: false }), io);
    } finally {
      session.close();
    }
    if (code === 0) return this.say(` => ${title}`);
    if (log.text === "" && spec.name === "scratch") log.text = 'exec: "/bin/sh": stat /bin/sh: no such file or directory\n';
    const shown = log.text.replace(/\n$/, "").split("\n").map((l) => `0.312 ${l}`.trimEnd()).join("\n");
    fail(` => ERROR ${title}\n------\n > ${title}:\n${shown}\n------\n${excerpt(this.text, this.file, x.line)}\nERROR: failed to solve: process "${argv.join(" ")}" did not complete successfully: exit code: ${code}`);
  }
}

const makeDirectory = (fs: VirtualFileSystem, path: string) => {
  path.split("/").slice(1).forEach((_, i, parts) => {
    const dir = `/${parts.slice(0, i + 1).join("/")}`;
    if (!fs.isDir(dir)) fs.put(dir, newDirectory("", "drwxr-xr-x", "root"));
  });
};

const findName = (fs: VirtualFileSystem, uid: string) => (fs.getItem("/etc/passwd")?.content ?? "").split("\n").map((l) => l.split(":")).find((r) => r[2] === uid)?.[0] ?? uid;
const modeOf = (octal: string) => "-" + octal.slice(-3).split("").map((d) => ["r", "w", "x"].map((c, i) => (Number(d) & (4 >> i) ? c : "-")).join("")).join("");

/** A dangling image: what is left when its name moves to a newer build. */
const orphan = (engine: DockerEngine, repository: string, tagName: string) => {
  engine.setImages(engine.images.map((i) => (i.repository === repository && i.tag === tagName ? { ...i, repository: "<none>", tag: "<none>" } : i)));
};

const readDockerfile = (session: ShellSession, io: Client["io"], path: string, file: string | undefined): { text: string; name: string } => {
  if (path === "-") return { text: io.in?.rest() ?? "", name: "Dockerfile" };
  const name = file ?? "Dockerfile";
  const at = file === undefined ? `${path}/Dockerfile` : file;
  const read = session.readForRedirect(at);
  if ("error" in read) return fail(`ERROR: failed to solve: failed to read dockerfile: open ${name.split("/").pop()}: no such file or directory`);
  return { text: read.content, name: name.split("/").pop()! };
};

export const build: DockerCommandFunction = function* (args, engine, client) {
  const { session, io } = client;
  const o = parseOptions("build", args, {
    bool: ["-q", "--quiet", "--no-cache", "--pull", "--rm", "--load"],
    value: ["-t", "--tag", "-f", "--file", "--build-arg", "--target", "--platform", "--progress", "--label", "--network"],
  });
  requireArgs("build", o.positional, 1, "docker buildx build [OPTIONS] PATH | URL | -", true);
  const [path] = o.positional;
  if (path !== "-" && !session.isDirectory(path)) fail(`ERROR: unable to prepare context: path "${path}" not found`);
  const names = o.all("-t", "--tag").map(parseRef);
  const bad = names.find((n) => !/^[a-z0-9]([a-z0-9._:/-]*[a-z0-9])?$/.test(n.repository));
  if (bad) fail(`ERROR: invalid tag "${refString(bad)}": ${/[A-Z]/.test(bad.repository) ? "repository name must be lowercase" : "invalid reference format"}`);

  const { text, name } = readDockerfile(session, io, path, o.get("-f", "--file"));
  const { stages, globals } = splitStages(parseDockerfile(text, name));
  const given = Object.fromEntries(o.all("--build-arg").map((a) => [a.split("=")[0], a.includes("=") ? a.slice(a.indexOf("=") + 1) : session.envVars[a] ?? ""]));
  const global: Record<string, string> = {};
  for (const g of globals) {
    const [key, value] = assignments(g.args.includes("=") ? g.args : `${g.args}=`)[0];
    global[key] = given[key] ?? expandVars(value, global);
  }

  const target = o.get("--target");
  const last = target === undefined ? stages.length - 1 : stages.findIndex((s) => s.name === target);
  if (last < 0) fail(`ERROR: failed to solve: target stage "${target}" could not be found`);
  // Only the stages the last one needs are built.
  const needed = new Set<number>([last]);
  for (let i = last; i >= 0; i--) {
    if (!needed.has(i)) continue;
    const refs = [stages[i].from, ...stages[i].instructions.map((x) => x.flags.from).filter(Boolean)];
    stages.slice(0, i).forEach((s, n) => refs.some((r) => r === s.name || r === String(n)) && needed.add(n));
  }

  const quiet = o.has("-q", "--quiet");
  const say = (line: string) => quiet || io.write([info(line)]);
  const steps = [...needed].reduce((n, i) => n + stages[i].instructions.filter((x) => x.name === "FROM" || STEPS.has(x.name)).length, 0);
  say(`[+] Building (${steps + 4} steps)\n => [internal] load build definition from ${name}\n => [internal] load .dockerignore`);
  const context = new Context(session.vfs, path === "-" ? "/nonexistent" : session.resolvePath(path));
  const builder = new Builder(engine, client, context, text, name, { args: given, noCache: o.has("--no-cache"), quiet });
  let result: Built | undefined;
  for (const i of [...needed].sort((a, b) => a - b)) result = yield* builder.stage(stages[i], i, needed.size > 1 ? `${stages[i].name} ` : "", global);
  const { image, key, history } = result!;

  const id = `sha256:${stableId(key)}`;
  const before = engine.images.find((i) => i.id === id);
  const size = formatSize(history.reduce((n, h) => n + h.size, 0));
  for (const n of names) if (!engine.images.some((i) => i.id === id && i.repository === n.repository && i.tag === n.tag)) orphan(engine, n.repository, n.tag);
  const made: DockerImage[] = (names.length > 0 ? names : [{ repository: "<none>", tag: "<none>" }])
    .filter((n) => !engine.images.some((i) => i.id === id && (n.repository === "<none>" || (i.repository === n.repository && i.tag === n.tag))))
    .map((n) => ({ id, ...n, size, created: before?.created ?? new Date().toISOString() }));
  engine.setImages([...engine.images.filter((i) => !(i.id === id && i.repository === "<none>" && names.length > 0)), ...made]);
  engine.contents = { ...engine.contents, [id]: { base: image.base, tag: image.tag, changes: image.changes, config: image.config, history } };

  if (quiet) io.write([out(id)]);
  say([" => exporting to image", " => => exporting layers", ` => => writing image ${id}`, ...names.map((n) => ` => => naming to docker.io/${n.repository.includes("/") ? "" : "library/"}${refString(n)}`)].join("\n"));
  if (names.length === 0 && !quiet) io.write([note("(this image has no name: use -t NAME to give it one)")]);
  return 0;
};

export const builderPrune = pruneCommand(
  "builder prune",
  ["-a", "--all"],
  () => "WARNING! This will remove all dangling build cache.",
  (engine) => {
    const freed = [...engine.buildCache.values()].reduce((n, l) => n + l.size, 0);
    engine.buildCache.clear();
    return `Total:\t${formatSize(freed)}`;
  }
);

/** `docker history`: the steps an image was made with. */
export const history: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("history", args, { bool: ["--no-trunc", "-q", "--quiet", "-H", "--human"] });
  requireArgs("history", o.positional, 1, "docker history [OPTIONS] IMAGE", true);
  const image = findImage(engine, o.positional[0]) ?? fail(`Error response from daemon: No such image: ${refString(parseRef(o.positional[0]))}`);
  const details = detailsOf(engine, image.id, o.positional[0]);
  const layers = [...(details.history ?? [{ command: `(base image ${details.base}:${details.tag})`, size: parseSize(image.size) }])].reverse();
  const cut = (s: string) => (o.has("--no-trunc") || s.length <= 45 ? s : `${s.slice(0, 44)}…`);
  return ["IMAGE          CREATED BY                                      SIZE", ...layers.map((l, i) => `${(i === 0 ? image.id.slice(7, 19) : "<missing>").padEnd(12)}   ${cut(l.command).padEnd(45)}   ${formatSize(l.size)}`)].join("\n");
};
