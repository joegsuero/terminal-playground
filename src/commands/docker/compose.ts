/**
 * `docker compose`: the containers, networks and volumes of a compose.yaml,
 * made with the same commands someone would type one by one.
 */
import type { DockerEngine } from "@/lib/DockerEngine";
import { ANSI } from "@/lib/ansi";
import { Input, Interrupt, nowhere, ProcessIO, rawText, Running } from "@/lib/process";
import { newFile } from "@/lib/vfs";
import { toYaml } from "@/lib/yaml";
import type { DockerContainer, LogEntry } from "@/types/types";
import { err, info, note, out } from "@/commands/linux/util";
import { Board } from "./board";
import { build } from "./build";
import { ComposeOptions, fingerprint, loadProject, Project, projectName, Service } from "./composeFile";
import { COMPOSE_HELP, COMPOSE_USAGE } from "./composeUsage";
import { attach, commandText, cp, create, createdText, exec, isUp, pause, run as runContainer, startContainer, startOfTail, stateOf, stats, statusText, stopContainer, top as containerTop, unpause } from "./containers";
import { emit, emitContainer } from "./events";
import { createVolume, filesOf, removeVolumeFiles } from "./files";
import { ensureImage, pushImage } from "./images";
import { network } from "./objects";
import { fullName } from "./registry";
import { forget, signalName } from "./runtime";
import { readLabels } from "./runOptions";
import { formatRows } from "./template";
import { ask, Client, DockerCommandFunction, DockerError, fail, findImage, newId, notSimulated, parseOptions, ParsedOptions, parseRef, portsText, readOptions, shortId, table, timeOption } from "./util";

export { COMPOSE_HELP } from "./composeUsage";

const LABEL = "com.docker.compose";
const VERSION = "2.29.7";
const COLORS = [ANSI.cyan, ANSI.yellow, ANSI.green, ANSI.magenta, ANSI.blue, ANSI.brightCyan, ANSI.brightGreen];

interface Context {
  project: Project;
  engine: DockerEngine;
  client: Client;
  /** Words after the subcommand. */
  args: string[];
  board: Board;
}

/** Progress goes to standard error, like the real one. */
const say = ({ client }: Context, text: string) => client.io.write([info(text)]);
const warn = (c: Context, text: string) => say(c, `WARN[0000] ${text}`);

const serviceOf = (c: DockerContainer) => c.labels?.[`${LABEL}.service`] ?? "";
const numberOf = (c: DockerContainer) => Number(c.labels?.[`${LABEL}.container-number`] ?? 1);
/** "web-1": how the logs call it. */
const shortName = (project: string, c: DockerContainer) => (c.name.startsWith(`${project}-`) ? c.name.slice(project.length + 1) : c.name);

const containersOf = (engine: DockerEngine, project: string, services?: string[]): DockerContainer[] =>
  engine.containers
    .filter((c) => c.labels?.[`${LABEL}.project`] === project && !c.labels[`${LABEL}.oneoff`] && (!services?.length || services.includes(serviceOf(c))))
    .sort((a, b) => serviceOf(a).localeCompare(serviceOf(b)) || numberOf(a) - numberOf(b));

/** The services someone named, or all of them. Naming one of a profile that is off turns it on. */
const chosen = (project: Project, names: string[], withNeeds = false): Service[] => {
  for (const n of names) {
    const off = project.disabled.find((s) => s.name === n);
    if (off) {
      project.disabled = project.disabled.filter((s) => s !== off);
      project.services.push(off);
    } else if (!project.services.some((s) => s.name === n)) fail(`no such service: ${n}`);
  }
  const wanted = new Set(names);
  if (withNeeds) for (const s of [...project.services].reverse()) if (wanted.has(s.name)) Object.keys(s.depends).forEach((d) => wanted.add(d));
  return names.length === 0 ? project.services : project.services.filter((s) => wanted.has(s.name));
};

/** Handlers written for `docker X` say "docker: " first, and "See docker X --help". */
const quietly = <T>(work: () => T): T => {
  try {
    return work();
  } catch (e) {
    if (e instanceof DockerError) return fail(e.message.replace(/^docker: /, "").replace(/\.?\nSee 'docker [\s\S]*$/, ""), e.note);
    throw e;
  }
};

const container = (c: Context, id: string) => c.engine.containers.find((x) => x.id === id);

// ---- Images -----------------------------------------------------------------------

function* buildServices(c: Context, services: Service[], options: string[] = []): Running<void> {
  const { client, engine } = c;
  c.board.finish();
  for (const s of services) {
    const b = s.build!;
    const file = b.inline !== undefined ? "-" : b.dockerfile && (b.dockerfile.startsWith("/") ? b.dockerfile : `${b.context}/${b.dockerfile}`);
    if (!client.session.isDirectory(b.context)) fail(`unable to prepare context: path "${b.context}" not found`);
    const io = b.inline === undefined ? client.io : { ...client.io, in: new Input(b.inline) };
    const status = yield* build(["-t", s.image, ...(file ? ["-f", file] : []), ...(b.target ? ["--target", b.target] : []), ...b.args.flatMap((a) => ["--build-arg", a]), ...b.labels.flatMap((l) => ["--label", l]), ...b.secrets.flatMap((x) => ["--secret", x]), ...options, b.context], engine, { ...client, io }) as Running;
    if (status !== 0) fail("");
    if (!options.includes("-q")) say(c, ` ✔ ${s.name}  Built`);
  }
}

const pullServices = (c: Context, services: Service[], o: { policy?: string; quiet?: boolean; force?: boolean; tolerant?: boolean } = {}) => {
  const policyOf = (s: Service) => (o.force ? "always" : o.policy ?? s.pull ?? "missing");
  const wanted = services.filter((s) => policyOf(s) === "always" || !findImage(c.engine, s.image));
  if (wanted.length === 0) return;
  c.board.finish();
  const board = new Board(c.client, "Pulling", o.quiet);
  for (const s of wanted) {
    const { image, err: problem } = ensureImage(c.engine, s.image, { policy: policyOf(s) === "never" ? "never" : "always" });
    board.set(s.name, image ? "Pulled" : "Error", image ? "done" : "failed");
    if (image || o.tolerant) continue;
    board.finish();
    quietly(() => fail(problem!));
  }
  board.finish();
};

// ---- Networks, volumes and containers ------------------------------------------------

/** Make the networks and volumes these services need and do not exist. */
const prepare = (c: Context, services: Service[]): void => {
  const { engine, project, client } = c;
  const used = new Set(services.flatMap((s) => s.networks.map((n) => n.name)));
  for (const n of project.networks.filter((x) => used.has(x.name) && !engine.networks.some((y) => y.name === x.name))) {
    if (n.external) fail(`network ${n.name} declared as external, but could not be found`);
    const options = [...(n.driver ? ["-d", n.driver] : []), ...(n.internal ? ["--internal"] : []), ...(n.attachable ? ["--attachable"] : []), ...(n.subnet ? ["--subnet", n.subnet] : []), ...(n.gateway ? ["--gateway", n.gateway] : []), ...n.labels.flatMap((l) => ["--label", l])];
    try {
      quietly(() => network(["create", ...options, n.name], engine, client));
    } catch (e) {
      c.board.set(`Network ${n.name}`, "Error", "failed");
      if (e instanceof DockerError) return fail(`failed to create network ${n.name}: ${e.message}`);
      throw e;
    }
    c.board.set(`Network ${n.name}`, "Created");
  }
  const mounted = new Set(services.flatMap((s) => s.options.filter((_, i) => s.options[i - 1] === "-v").map((v) => v.split(":")[0])));
  for (const v of project.volumes.filter((x) => mounted.has(x.name) && !engine.volumes.some((y) => y.name === x.name))) {
    if (v.external) fail(`external volume "${v.name}" not found`);
    createVolume(engine, v.name, { labels: readLabels(v.labels), ...(v.options.length > 0 && { options: readLabels(v.options) }) });
    c.board.set(`Volume "${v.name}"`, "Created");
  }
};

const containerName = (project: Project, s: Service, n: number) => s.containerName ?? `${project.name}-${s.name}-${n}`;

const createContainer = (c: Context, s: Service, n: number): DockerContainer => {
  const { engine, client, project } = c;
  if (s.containerName && s.scale > 1) fail(`WARNING: The "${s.name}" service is using the custom container name "${s.containerName}". Docker requires each container to have a unique name. Remove the custom name to scale the service`);
  const image = findImage(engine, s.image)!;
  const labels = { project: project.name, service: s.name, "container-number": n, "config-hash": fingerprint(s, image.id), "project.config_files": project.file, "project.working_dir": project.dir };
  const id = quietly(() =>
    create([
      ...s.options,
      ...s.ports.flatMap((p) => ["-p", p]),
      "--name", containerName(project, s, n),
      "--network", s.networks[0].name,
      ...Object.entries(labels).flatMap(([k, v]) => ["-l", `${LABEL}.${k}=${v}`]),
      s.image,
      ...s.command,
    ], engine, client)
  ) as string;
  return finishContainer(c, s, id);
};

/** What the options of `docker create` cannot say. */
const finishContainer = (c: Context, s: Service, id: string): DockerContainer => {
  c.engine.update(id, { networks: s.networks, ...(s.healthcheck && { healthcheck: s.healthcheck }) });
  const made = container(c, id)!;
  const files = filesOf(c.engine, made);
  for (const { target, content } of s.files) files.put(target, newFile("", content, "root"));
  return made;
};

const remove = (engine: DockerEngine, c: DockerContainer, volumes = false) => {
  if (isUp(c)) stopContainer(engine, c.id);
  forget(engine, c.id);
  if (volumes) engine.removeAnonymousVolumes(c);
};

const start = (c: Context, x: DockerContainer) => {
  const process = startContainer(c.engine, container(c, x.id)!, { size: c.client.session.size });
  if ("problem" in process) {
    if (process.note) c.client.io.write([note(process.note)]);
    return fail(process.problem);
  }
  process.step();
};

/** Wait until a container is healthy. It is asked every second, so nobody waits 30 for good news; bad news take their time. */
function* healthy(c: Context, x: DockerContainer, until = Infinity): Running<void> {
  const { engine, board } = c;
  const label = `Container ${x.name}`;
  board.set(label, "Waiting", "working");
  for (;;) {
    const now = container(c, x.id);
    const status = now?.health?.status;
    const gone = !now || !isUp(now);
    if (gone || !status || status === "unhealthy" || Date.now() > until) {
      board.set(label, "Error", "failed");
      fail(`dependency failed to start: container ${x.name} ${gone ? `exited (${now?.exitCode ?? 1})` : !status ? "has no healthcheck configured" : status === "unhealthy" ? "is unhealthy" : "is not healthy yet: timeout"}`);
    }
    if (status === "healthy") break;
    const check = engine.checks.get(x.id);
    check?.peek();
    if (container(c, x.id)?.health?.status === "healthy") continue;
    board.draw();
    yield { wait: Math.min(check?.interval ?? 1000, 1000) };
  }
  board.set(label, "Healthy");
}

/** What `depends_on: condition:` asks for. */
function* waitFor(c: Context, s: Service): Running<void> {
  for (const [name, condition] of Object.entries(s.depends)) {
    for (const x of containersOf(c.engine, c.project.name, [name])) {
      if (condition === "service_healthy") yield* healthy(c, x);
      if (condition !== "service_completed_successfully") continue;
      const process = c.engine.processes.get(x.id);
      while (process && process.code === undefined) {
        c.board.set(`Container ${x.name}`, "Waiting", "working");
        c.board.draw();
        yield { wait: 200 };
      }
      const code = process?.code ?? x.exitCode ?? 0;
      c.board.set(`Container ${x.name}`, code === 0 ? "Exited" : `service "${name}" didn't complete successfully: exit ${code}`, code === 0 ? "done" : "failed");
      if (code !== 0) fail(`service "${name}" didn't complete successfully: exit ${code}`);
    }
  }
}

interface UpOptions {
  build?: boolean;
  noBuild?: boolean;
  /** Make the containers again, or leave them as they are, whatever changed. */
  recreate?: "always" | "never";
  start?: boolean;
  orphans?: boolean;
  freshVolumes?: boolean;
  pull?: string;
  quietPull?: boolean;
  scale?: Record<string, number>;
}

const readUp = (c: Context, o: ParsedOptions, more: UpOptions = {}): UpOptions => {
  if (o.has("--force-recreate") && o.has("--no-recreate")) fail("--force-recreate and --no-recreate are incompatible");
  if (o.has("--build") && o.has("--no-build")) fail("--build and --no-build are incompatible");
  const pull = o.get("--pull");
  if (pull !== undefined && !["always", "missing", "never", "build", "policy"].includes(pull)) fail(`invalid --pull option "${pull}"`);
  return {
    build: o.has("--build"), noBuild: o.has("--no-build"), recreate: o.has("--force-recreate") ? "always" : o.has("--no-recreate") ? "never" : undefined,
    orphans: o.has("--remove-orphans"), freshVolumes: o.has("-V", "--renew-anon-volumes"), pull: pull === "policy" ? undefined : pull, quietPull: o.has("--quiet-pull"), scale: readScale(c, o.all("--scale")), ...more,
  };
};

const readScale = (c: Context, list: string[]): Record<string, number> =>
  Object.fromEntries(
    list.map((s) => {
      const m = s.match(/^(.+)=(\d+)$/) ?? fail(`invalid --scale option "${s}". Should be SERVICE=NUM`);
      chosen(c.project, [m[1]]);
      return [m[1], Number(m[2])];
    })
  );

/** Make things be as the file says, touching only what is different. */
function* bringUp(c: Context, services: Service[], o: UpOptions = {}): Running<void> {
  const { engine, project, board } = c;
  pullServices(c, services.filter((s) => !s.build), { policy: o.pull, quiet: o.quietPull });
  const toBuild = services.filter((s) => s.build && (o.build || !findImage(engine, s.image)));
  if (o.noBuild && toBuild.length > 0) fail(`no such image: ${toBuild[0].image}`);
  yield* buildServices(c, toBuild);

  const known = new Set([...project.services, ...project.disabled].map((s) => s.name));
  const orphans = containersOf(engine, project.name).filter((x) => !known.has(serviceOf(x)));
  if (orphans.length > 0 && !o.orphans) {
    warn(c, `Found orphan containers ([${orphans.map((x) => x.name).join(" ")}]) for this project. If you removed or renamed this service in your compose file, you can run this command with the --remove-orphans flag to clean it up.`);
  }
  for (const s of services) s.scale = o.scale?.[s.name] ?? s.scale;
  try {
    prepare(c, services);
    if (o.orphans) {
      for (const x of orphans) {
        remove(engine, x);
        board.set(`Container ${x.name}`, "Removed");
      }
    }
    // They all exist before the first one starts.
    for (const s of services) createService(c, s, o);
    if (o.start !== false) for (const s of services) yield* startService(c, s);
  } finally {
    board.finish();
  }
}

const createService = (c: Context, s: Service, o: UpOptions): void => {
  const { engine, project, board } = c;
  const image = findImage(engine, s.image)!;
  const now = containersOf(engine, project.name, [s.name]);
  for (const extra of now.filter((x) => numberOf(x) > s.scale)) {
    remove(engine, extra);
    board.set(`Container ${extra.name}`, "Removed");
  }
  for (let n = 1; n <= s.scale; n++) {
    let x = now.find((y) => numberOf(y) === n);
    const label = `Container ${x?.name ?? containerName(project, s, n)}`;
    const changed = x && (o.recreate === "always" || (o.recreate !== "never" && x.labels?.[`${LABEL}.config-hash`] !== fingerprint(s, image.id)));
    if (x && changed) {
      board.set(label, "Recreate", "working");
      // The new one keeps the data of the volumes without a name.
      const kept = o.freshVolumes ? [] : (x.mounts ?? []).filter((m) => /^[0-9a-f]{64}:/.test(m));
      remove(engine, x, o.freshVolumes);
      x = createContainer(c, s, n);
      if (kept.length > 0) {
        const at = (m: string) => m.split(":")[1];
        engine.update(x.id, { mounts: (x.mounts ?? []).map((m) => kept.find((k) => at(k) === at(m)) ?? m) });
        engine.files.delete(x.id);
        finishContainer(c, s, x.id);
      }
      board.set(label, "Recreated");
    } else if (!x) {
      x = createContainer(c, s, n);
      board.set(label, "Created");
    } else if (isUp(x)) board.set(label, "Running");
  }
};

function* startService(c: Context, s: Service): Running<void> {
  const { engine, project, board } = c;
  const list = containersOf(engine, project.name, [s.name]).filter((x) => !isUp(x));
  if (list.length > 0) yield* waitFor(c, s);
  for (const x of list) {
    board.set(`Container ${x.name}`, "Starting", "working");
    try {
      start(c, x);
    } catch (e) {
      // It was made, whatever happens when it starts.
      board.set(`Container ${x.name}`, "Error", "failed");
      throw e;
    }
    board.set(`Container ${x.name}`, "Started");
  }
}

// ---- Logs ----------------------------------------------------------------------------

/** What containers print, each line behind the name of its own. */
class LogReader {
  private readonly last = new Map<string, LogEntry | undefined>();
  private readonly width: number;
  constructor(
    private readonly c: Context,
    private readonly list: DockerContainer[],
    private readonly o: { color: boolean; prefix: boolean; times?: boolean; since?: number; until?: number }
  ) {
    this.width = Math.max(0, ...list.map((x) => shortName(c.project.name, x).length));
  }

  private entries(id: string): LogEntry[] {
    return this.c.engine.containers.find((x) => x.id === id)?.logs ?? [];
  }

  /** Start `tail` lines before the end. */
  skip(tail: number) {
    for (const { id } of this.list) {
      const all = this.entries(id);
      this.last.set(id, all[startOfTail(all, tail) - 1]);
    }
  }

  /** Go on after these lines. */
  after(entries: Map<string, LogEntry | undefined>) {
    for (const [id, entry] of entries) this.last.set(id, entry);
  }

  prefix(container: DockerContainer): string {
    if (!this.o.prefix) return "";
    const i = this.list.findIndex((x) => x.id === container.id);
    const name = `${shortName(this.c.project.name, container).padEnd(this.width)}  | `;
    return this.o.color ? `${COLORS[i % COLORS.length]}${name}${ANSI.reset}` : name;
  }

  show() {
    const fresh = this.list.flatMap((container) => {
      const all = this.entries(container.id);
      const last = this.last.get(container.id);
      const list = all.slice(last ? all.indexOf(last) + 1 : 0);
      if (all.length > 0) this.last.set(container.id, all[all.length - 1]);
      return list.filter((e) => e.at >= (this.o.since ?? -Infinity) && e.at <= (this.o.until ?? Infinity)).map((entry) => ({ container, entry }));
    });
    // In the order it happened, whoever said it.
    fresh.sort((a, b) => a.entry.at - b.entry.at);
    for (const { container, entry } of fresh) {
      if (entry.note) {
        this.c.client.io.write([note(entry.text)]);
        continue;
      }
      const time = this.o.times ? `${new Date(entry.at).toISOString().replace("Z", "000000Z")} ` : "";
      this.c.client.io.out.write(rawText(`${this.prefix(container)}${time}${entry.text.replace(/\n?$/, "\n")}`));
    }
  }
}

const isLive = ({ client: { io } }: Context) => io.interpreter.isLive(io);

/** `up` without -d: show the logs until everything ends or someone presses Ctrl+C. */
function* follow(c: Context, list: DockerContainer[], reader: LogReader, abort: "never" | "exit" | "failure", from?: string): Running {
  const { engine, client } = c;
  const left = new Set(list.map((x) => x.id));
  const stopAll = () => {
    const up = list.filter((x) => engine.processes.has(x.id) || engine.containers.some((y) => y.id === x.id && y.restarting)).reverse();
    up.forEach((x) => stopContainer(engine, x.id));
    reader.show();
    if (up.length === 0) return;
    const board = new Board(client, "Stopping");
    up.forEach((x) => board.set(`Container ${x.name}`, "Stopped"));
    board.finish();
  };
  try {
    for (;;) {
      reader.show();
      for (const id of left) {
        const now = engine.containers.find((x) => x.id === id);
        if (now && isUp(now)) continue;
        left.delete(id);
        if (!now) continue;
        client.io.write([out(`${shortName(c.project.name, now)} exited with code ${now.exitCode ?? 0}`)]);
        if (abort === "exit" || (abort === "failure" && now.exitCode)) {
          client.io.write([out("Aborting on container exit...")]);
          stopAll();
          const chosen = from === undefined ? now : list.map((x) => engine.containers.find((y) => y.id === x.id)!).find((x) => serviceOf(x) === from);
          return chosen?.exitCode ?? 0;
        }
      }
      if (left.size === 0) return 0;
      yield { wait: 200 };
    }
  } catch (e) {
    if (!(e instanceof Interrupt)) throw e;
    client.io.write([out("Gracefully stopping... (press Ctrl+C again to force)")]);
    stopAll();
    return 130;
  }
}

// ---- Subcommands ----------------------------------------------------------------------

type Handler = (c: Context) => Running | string | void;

const options = (c: Context, name: string, stopAtPositional = false): ParsedOptions => readOptions(`compose ${name}`, c.args, stopAtPositional);

const up: Handler = function* (c) {
  const o = options(c, "up");
  const { engine, project } = c;
  const detached = o.has("-d", "--detach");
  const from = o.get("--exit-code-from");
  const abort = o.has("--abort-on-container-exit") || from !== undefined ? "exit" : o.has("--abort-on-container-failure") ? "failure" : "never";
  if (detached && abort !== "never") fail("--abort-on-container-exit and --detach are incompatible");
  if (detached && o.all("--attach").length > 0) fail("--detach cannot be combined with --attach");
  const services = chosen(project, o.positional, !o.has("--no-deps"));
  chosen(project, [...o.all("--attach"), ...o.all("--no-attach"), ...(from ? [from] : [])]);
  // What they said before today is for `logs`.
  const before = new Map(containersOf(engine, project.name).map((x) => [x.id, x.logs?.[x.logs.length - 1]]));
  yield* bringUp(c, services, readUp(c, o, { start: !o.has("--no-start") }));
  if (o.has("--wait")) {
    const limit = o.get("--wait-timeout") === undefined ? Infinity : Date.now() + Number(o.get("--wait-timeout")) * 1000;
    try {
      for (const x of containersOf(engine, project.name, services.map((s) => s.name))) {
        if (container(c, x.id)?.health) yield* healthy(c, x, limit);
        else if (!isUp(container(c, x.id)!)) {
          c.board.set(`Container ${x.name}`, "Error", "failed");
          fail(`container ${x.name} exited (${x.exitCode ?? 0})`);
        } else c.board.set(`Container ${x.name}`, "Healthy");
      }
    } finally {
      c.board.finish();
    }
  }
  if (detached || o.has("--no-start", "--wait")) return 0;

  const silent = o.all("--no-attach");
  const names = (o.all("--attach").length > 0 ? services.filter((s) => o.all("--attach").includes(s.name)) : o.positional.length > 0 ? services.filter((s) => o.positional.includes(s.name)) : services).map((s) => s.name).filter((n) => !silent.includes(n));
  const list = names.length === 0 ? [] : containersOf(engine, project.name, names);
  c.client.io.write([out(`Attaching to ${list.map((x) => shortName(project.name, x)).join(", ")}`)]);
  const reader = new LogReader(c, list, { color: isLive(c) && !o.has("--no-color"), prefix: !o.has("--no-log-prefix"), times: o.has("--timestamps") });
  reader.after(before);
  return yield* follow(c, containersOf(engine, project.name, services.map((s) => s.name)), reader, abort, from);
};

const down: Handler = (c) => {
  const o = options(c, "down");
  const { engine, project, board } = c;
  const services = chosen(project, o.positional);
  const some = o.positional.length > 0;
  const known = new Set((some ? services : [...services, ...project.disabled]).map((s) => s.name));
  const order = project.services.map((s) => s.name);
  const list = containersOf(engine, project.name)
    .filter((x) => known.has(serviceOf(x)) || (!some && o.has("--remove-orphans")))
    .sort((a, b) => order.indexOf(serviceOf(b)) - order.indexOf(serviceOf(a)));
  const volumes = o.has("-v", "--volumes") && !some ? project.volumes.filter((v) => !v.external && engine.volumes.some((x) => x.name === v.name)) : [];
  const networks = some ? [] : project.networks.filter((n) => !n.external && engine.networks.some((x) => x.name === n.name));
  const rmi = o.get("--rmi");
  if (rmi !== undefined && !["all", "local"].includes(rmi)) fail(`invalid value for --rmi: "${rmi}"`);
  const images = rmi ? services.filter((s) => (rmi === "all" || s.image === `${project.name}-${s.name}`) && findImage(engine, s.image)) : [];
  if (list.length + volumes.length + networks.length + images.length === 0) return warn(c, `Warning: No resource found to remove for project "${project.name}".`);

  for (const x of list) {
    remove(engine, x, o.has("-v", "--volumes"));
    board.set(`Container ${x.name}`, "Removed");
  }
  for (const name of new Set(images.map((s) => s.image))) {
    const r = parseRef(name);
    const users = engine.containers.some((x) => x.imageId === findImage(engine, name)?.id);
    if (!users) engine.setImages(engine.images.filter((i) => !(i.repository === r.repository && i.tag === r.tag)));
    board.set(`Image ${r.repository}:${r.tag}`, users ? "Resource is still in use" : "Removed");
  }
  for (const v of volumes) {
    const users = engine.containers.some((x) => (x.mounts ?? []).some((m) => m.split(":")[0] === v.name));
    if (!users) {
      engine.volumes = engine.volumes.filter((x) => x.name !== v.name);
      removeVolumeFiles(engine, v.name);
      emit(engine, "volume", "destroy", v.name, { driver: "local" });
    }
    board.set(`Volume ${v.name}`, users ? "Resource is still in use" : "Removed");
  }
  for (const n of networks) {
    const users = engine.containers.some((x) => isUp(x) && x.networks?.some((a) => a.name === n.name));
    if (!users) quietly(() => network(["rm", n.name], engine, c.client));
    board.set(`Network ${n.name}`, users ? "Resource is still in use" : "Removed");
  }
};

const PS_HEADERS = { ID: "CONTAINER ID", Name: "NAME", Names: "NAME", Image: "IMAGE", Command: "COMMAND", Service: "SERVICE", RunningFor: "CREATED", Status: "STATUS", State: "STATE", Ports: "PORTS", Health: "HEALTH", ExitCode: "EXIT CODE", Project: "PROJECT", Labels: "LABELS" };

const ps: Handler = (c) => {
  const o = options(c, "ps");
  const services = chosen(c.project, o.positional);
  const status = [...o.all("--status"), ...o.all("--filter").map((f) => (/^status=/.test(f) ? f.slice(7) : fail(`arguments to --filter should be in form KEY=VAL`)))];
  const list = containersOf(c.engine, c.project.name, o.positional)
    .filter((x) => (status.length > 0 ? status.includes(stateOf(x)) : o.has("-a", "--all") || isUp(x)))
    .filter((x) => !o.off("--orphans") || services.some((s) => s.name === serviceOf(x)));
  if (o.has("--services")) return [...new Set(list.map(serviceOf))].join("\n");
  if (o.has("-q", "--quiet")) return list.map((x) => x.id).join("\n");
  const rows = list.map((x) => ({
    ID: shortId(x.id), Name: x.name, Names: x.name, Image: x.image, Command: commandText(x, o.has("--no-trunc")), Service: serviceOf(x), Project: c.project.name, RunningFor: createdText(x),
    Status: statusText(x), State: stateOf(x), Health: x.health?.status ?? "", ExitCode: x.exitCode ?? 0, Ports: portsText(x), Labels: Object.entries(x.labels ?? {}).map(([k, v]) => `${k}=${v}`).join(","),
  }));
  const format = o.get("--format");
  return formatRows(!format || format === "table" ? "table {{.Name}}\t{{.Image}}\t{{.Command}}\t{{.Service}}\t{{.RunningFor}}\t{{.Status}}\t{{.Ports}}" : format, rows, PS_HEADERS);
};

const logs: Handler = function* (c) {
  const o = options(c, "logs");
  chosen(c.project, o.positional);
  const index = o.get("--index");
  const list = containersOf(c.engine, c.project.name, o.positional).filter((x) => index === undefined || numberOf(x) === Number(index));
  const reader = new LogReader(c, list, { color: isLive(c) && !o.has("--no-color"), prefix: !o.has("--no-log-prefix"), times: o.has("-t", "--timestamps"), since: timeOption(o, "--since"), until: timeOption(o, "--until") });
  const tail = o.get("-n", "--tail");
  if (tail !== undefined && tail !== "all") reader.skip(Number(tail) || 0);
  reader.show();
  while (o.has("-f", "--follow") && list.some((x) => isUp(container(c, x.id) ?? x))) {
    yield { wait: 200 };
    reader.show();
  }
  return 0;
};

/** stop, start, restart, kill...: the same for each container, and say so. */
const each = (name: string, what: string, wanted: (x: DockerContainer) => boolean, fn: (c: Context, x: DockerContainer, o: ParsedOptions) => void, reverse = false): Handler =>
  (c) => {
    const o = options(c, name);
    chosen(c.project, o.positional);
    const all = containersOf(c.engine, c.project.name, o.positional);
    if (all.length === 0 && ["start", "restart"].includes(name)) fail(`service "${o.positional[0] ?? c.project.services[0].name}" has no container to start`);
    const order = c.project.services.map((s) => s.name);
    const list = all.filter(wanted).sort((a, b) => (order.indexOf(serviceOf(a)) - order.indexOf(serviceOf(b))) * (reverse ? -1 : 1));
    for (const x of list) {
      fn(c, x, o);
      c.board.set(`Container ${x.name}`, what);
    }
  };

const rm: Handler = function* (c) {
  const o = options(c, "rm");
  chosen(c.project, o.positional);
  const list = containersOf(c.engine, c.project.name, o.positional).filter((x) => o.has("-s", "--stop") || !isUp(x));
  if (list.length === 0) {
    say(c, "No stopped containers");
    return 0;
  }
  if (!o.has("-f", "--force") && !(yield* ask(c.client.io, `? Going to remove ${list.map((x) => x.name).join(", ")} (y/N) `))) return 0;
  for (const x of list) {
    remove(c.engine, x, o.has("-v", "--volumes"));
    c.board.set(`Container ${x.name}`, "Removed");
  }
  return 0;
};

/** -it, when there is someone to type. */
const terminal = (c: Context, off: boolean): string[] => (!off && !c.client.io.in && isLive(c) ? ["-it"] : c.client.io.in ? ["-i"] : []);
const flags = (o: ParsedOptions, ...names: [string, string][]) => names.flatMap(([short, long]) => o.all(short, long).flatMap((v) => [long, v]));

/** The running container of a service: the first one, or that of --index. */
const running = (c: Context, service: string, o: ParsedOptions): DockerContainer => {
  chosen(c.project, [service]);
  const index = o.get("--index");
  const list = containersOf(c.engine, c.project.name, [service]).filter(isUp);
  if (list.length === 0) fail(`service "${service}" is not running`);
  return (index === undefined ? list[0] : list.find((x) => numberOf(x) === Number(index))) ?? fail(`service "${service}" is not running container #${index}`);
};
const needs = (c: Context, name: string, list: string[], n: number, exact = false) => {
  if (list.length < n || (exact && list.length > n)) fail(`"docker compose ${name}" requires ${exact ? "exactly" : "at least"} ${n} argument${n === 1 ? "" : "s"}.\nSee 'docker compose ${name} --help'.\n\nUsage:  ${COMPOSE_USAGE[`compose ${name}`].usage}\n\n${COMPOSE_USAGE[`compose ${name}`].about}`);
};

const execIn: Handler = function* (c) {
  const o = options(c, "exec", true);
  needs(c, "exec", o.positional, 2);
  const [service, ...command] = o.positional;
  const x = running(c, service, o);
  const detach = o.has("-d", "--detach");
  return yield* exec([...(detach ? ["-d"] : terminal(c, o.has("-T", "--no-TTY"))), ...flags(o, ["-e", "--env"], ["-u", "--user"], ["-w", "--workdir"]), x.name, ...command], c.engine, c.client) as Running;
};

/** Options of a service without those that are not for a container that runs once. */
const onceOptions = (list: string[]) => list.filter((f, i) => f !== "-i" && f !== "-t" && f !== "--restart" && list[i - 1] !== "--restart");

const runOnce: Handler = function* (c) {
  const o = options(c, "run", true);
  needs(c, "run", o.positional, 1);
  const [service, ...command] = o.positional;
  const [s] = chosen(c.project, [service]);
  const others = o.has("--no-deps") ? [] : chosen(c.project, [service], true).filter((x) => x !== s);
  if (others.length > 0) yield* bringUp(c, others);
  pullServices(c, s.build ? [] : [s], { quiet: o.has("--quiet-pull") });
  if (s.build && (o.has("--build") || !findImage(c.engine, s.image))) yield* buildServices(c, [s]);
  prepare(c, [s]);
  if (!o.has("--no-deps")) yield* waitFor(c, s);
  c.board.finish();
  const detach = o.has("-d", "--detach");
  const args = [
    ...onceOptions(s.options),
    ...(o.has("--service-ports", "-P") ? s.ports.flatMap((p) => ["-p", p]) : []),
    ...flags(o, ["-e", "--env"], ["-u", "--user"], ["-w", "--workdir"], ["-p", "--publish"], ["-v", "--volume"], ["-l", "--label"], ["", "--cap-add"], ["", "--cap-drop"]),
    ...(o.get("--entrypoint") !== undefined ? ["--entrypoint", o.get("--entrypoint")!] : []),
    ...(o.has("--rm") ? ["--rm"] : []),
    ...(detach ? ["-d"] : terminal(c, o.has("-T", "--no-TTY"))),
    "--name", o.get("--name") ?? `${c.project.name}-${service}-run-${newId().slice(0, 12)}`,
    "--network", s.networks[0].name,
    ...(o.has("--use-aliases") && s.networks[0].name !== "bridge" ? s.networks[0].aliases.flatMap((a) => ["--network-alias", a]) : []),
    "-l", `${LABEL}.project=${c.project.name}`, "-l", `${LABEL}.service=${service}`, "-l", `${LABEL}.oneoff=True`,
    s.image,
    ...(command.length > 0 ? command : s.command),
  ];
  return yield* runContainer(args, c.engine, c.client) as Running;
};

const config: Handler = (c) => {
  const o = options(c, "config");
  const services = chosen(c.project, o.positional);
  const { model } = c.project;
  const deliver = (text: string) => {
    const file = o.get("-o", "--output");
    if (!file) return text;
    if (!c.client.session.createFile(file, `${text}\n`)) fail(`open ${file}: ${c.client.session.problem.toLowerCase()}`);
  };
  if (o.has("-q", "--quiet")) return;
  if (o.has("--services")) return deliver(services.map((s) => s.name).join("\n"));
  if (o.has("--images")) return deliver(services.map((s) => s.image).join("\n"));
  if (o.has("--volumes")) return deliver(c.project.volumes.map((v) => v.key).join("\n"));
  if (o.has("--profiles")) return deliver([...new Set([...c.project.services, ...c.project.disabled].flatMap((s) => s.profiles))].sort().join("\n"));
  if (o.has("--environment")) return deliver(Object.entries(c.project.vars).map(([k, v]) => `${k}=${v ?? ""}`).sort().join("\n"));
  const hash = o.get("--hash");
  if (hash !== undefined) return deliver(services.filter((s) => hash === "*" || hash.split(",").includes(s.name)).map((s) => `${s.name} ${fingerprint(s, "")}`).join("\n"));
  const only = o.positional.length === 0 ? model : { ...model, services: Object.fromEntries(Object.entries(model.services as object).filter(([k]) => services.some((s) => s.name === k))) };
  const format = o.get("--format") ?? "yaml";
  if (!["yaml", "json"].includes(format)) fail(`unsupported format "${format}"`);
  return deliver(format === "json" ? JSON.stringify(only, null, 2) : toYaml(only).trimEnd());
};

const copy: Handler = (c) => {
  const o = options(c, "cp");
  needs(c, "cp", o.positional, 2, true);
  const [from, to] = o.positional;
  /** SERVICE:PATH -> the container it is. Copying to a service goes to all of its containers. */
  const side = (text: string) => {
    const m = text.match(/^([^/.:][^:]*):(.*)$/);
    if (!m) return null;
    chosen(c.project, [m[1]]);
    const list = containersOf(c.engine, c.project.name, [m[1]]).filter((x) => o.get("--index") === undefined || numberOf(x) === Number(o.get("--index")));
    return list.length > 0 ? list.map((x) => ({ x, path: m[2] })) : fail(`no container found for service "${m[1]}"`);
  };
  const [source, target] = [side(from), side(to)];
  if (source && target) fail("copying between services is not supported");
  if (!source && !target) fail("unknown copy direction");
  for (const { x, path } of source ? source.slice(0, 1) : target!) {
    const [a, b] = source ? [`${x.name}:${path}`, to] : [from, `${x.name}:${path}`];
    quietly(() => cp([a, b], c.engine, c.client));
    c.board.set(`${x.name} copy ${a} to ${b}`, "Copied");
  }
};

/** `docker compose events`: what happens to the containers of the project. */
const watchEvents: Handler = function* (c) {
  const o = options(c, "events");
  chosen(c.project, o.positional);
  let seen = c.engine.events[c.engine.events.length - 1]?.n ?? 0;
  while (isLive(c)) {
    for (const e of c.engine.events.filter((x) => x.n > seen)) {
      seen = e.n;
      const service = e.attributes[`${LABEL}.service`];
      if (e.type !== "container" || e.attributes[`${LABEL}.project`] !== c.project.name || (o.positional.length > 0 && !o.positional.includes(service))) continue;
      const time = new Date(e.at).toISOString();
      const own = Object.fromEntries(Object.entries(e.attributes).filter(([k]) => !k.startsWith(LABEL)));
      c.client.io.write([out(o.has("--json") ? JSON.stringify({ action: e.action, attributes: own, id: e.id, service, time, type: "container" }) : `${time.replace("T", " ").replace("Z", "000")} container ${e.action} ${e.id} (${Object.entries(own).map(([k, v]) => `${k}=${v}`).join(", ")})`)]);
    }
    yield { wait: 200 };
  }
  return 0;
};

const waitAll: Handler = function* (c) {
  const o = options(c, "wait");
  needs(c, "wait", o.positional, 1);
  chosen(c.project, o.positional);
  const list = containersOf(c.engine, c.project.name, o.positional);
  if (list.length === 0) fail(`no containers for project "${c.project.name}"`);
  let status = 0;
  for (const x of list) {
    const process = c.engine.processes.get(x.id);
    while (process && process.code === undefined) yield { wait: 200 };
    status = process?.code ?? container(c, x.id)?.exitCode ?? 0;
    c.client.io.write([out(`container "${x.name}" exited with status code ${status}`)]);
  }
  if (o.has("--down-project")) down({ ...c, args: [] });
  return status;
};

const handlers: Record<string, Handler> = {
  attach: function* (c) {
    const o = options(c, "attach");
    needs(c, "attach", o.positional, 1, true);
    return yield* attach([running(c, o.positional[0], o).name], c.engine, c.client) as Running;
  },
  build: function* (c) {
    const o = options(c, "build");
    const services = chosen(c.project, o.positional, o.has("--with-dependencies")).filter((s) => s.build);
    if (services.length === 0) warn(c, "No services to build");
    yield* buildServices(c, services, [...(o.has("--no-cache") ? ["--no-cache"] : []), ...(o.has("-q", "--quiet") ? ["-q"] : []), ...(o.has("--push") ? ["--push"] : []), ...o.all("--build-arg").flatMap((a) => ["--build-arg", a])]);
    return 0;
  },
  config,
  cp: copy,
  create: function* (c) {
    const o = options(c, "create");
    yield* bringUp(c, chosen(c.project, o.positional, true), readUp(c, o, { start: false }));
    return 0;
  },
  down,
  events: watchEvents,
  exec: execIn,
  images: (c) => {
    const o = options(c, "images");
    chosen(c.project, o.positional);
    const list = containersOf(c.engine, c.project.name, o.positional);
    if (o.has("-q", "--quiet")) return [...new Set(list.map((x) => shortId(x.imageId ?? "")))].join("\n");
    const rows = list.map((x) => ({ ContainerName: x.name, ...{ Repository: parseRef(x.image).repository, Tag: parseRef(x.image).tag }, ID: shortId(x.imageId ?? ""), Size: findImage(c.engine, x.image)?.size ?? "" }));
    return o.get("--format") === "json" ? JSON.stringify(rows) : table(["CONTAINER", "REPOSITORY", "TAG", "IMAGE ID", "SIZE"], rows.map((r) => Object.values(r)), 20);
  },
  kill: each("kill", "Killed", (x) => x.status === "running", ({ engine }, x, o) => {
    const text = o.get("-s", "--signal") ?? "KILL";
    stopContainer(engine, x.id, signalName(text) ?? fail(`Error response from daemon: invalid signal: ${text}`));
  }),
  logs,
  pause: each("pause", "Paused", (x) => x.status === "running" && !x.paused, (c, x) => void pause([x.name], c.engine, c.client)),
  port: (c) => {
    const o = options(c, "port");
    needs(c, "port", o.positional, 2, true);
    const [service, inside] = o.positional;
    const x = running(c, service, o);
    const udp = o.get("--protocol") === "udp";
    const found = x.ports.find((p) => p.split(":")[1] === inside && !!x.bindings?.[p]?.udp === udp) ?? fail(`no port ${inside}/${udp ? "udp" : "tcp"} for container ${x.name}: ${x.ports.join(", ")}`);
    return `${x.bindings?.[found]?.ip ?? "0.0.0.0"}:${found.split(":")[0]}`;
  },
  ps,
  pull: (c) => {
    const o = options(c, "pull");
    const services = chosen(c.project, o.positional, o.has("--include-deps"));
    pullServices(c, services.filter((s) => !s.build), { quiet: o.has("-q", "--quiet"), force: o.get("--policy") !== "missing", tolerant: o.has("--ignore-pull-failures") });
  },
  push: (c) => {
    const o = options(c, "push");
    const board = new Board(c.client, "Pushing", o.has("-q", "--quiet"));
    for (const s of chosen(c.project, o.positional, o.has("--include-deps")).filter((x) => x.build)) {
      const image = findImage(c.engine, s.image);
      try {
        if (!image) fail(`An image does not exist locally with the tag: ${s.image}`);
        pushImage(c.engine, image!);
        board.set(s.name, "Pushed");
      } catch (e) {
        if (!(e instanceof DockerError)) throw e;
        board.set(s.name, "Error", "failed");
        if (o.has("--ignore-push-failures")) continue;
        board.finish();
        fail(e.message, e.note ?? `(${s.name} is pushed to ${fullName(parseRef(s.image).repository)})`);
      }
    }
    board.finish();
  },
  restart: each("restart", "Started", () => true, (c, x) => {
    if (isUp(x)) stopContainer(c.engine, x.id);
    start(c, x);
    emitContainer(c.engine, x, "restart");
  }),
  rm,
  run: runOnce,
  scale: function* (c) {
    const o = options(c, "scale");
    needs(c, "scale", o.positional, 1);
    const scale = readScale(c, o.positional);
    yield* bringUp(c, chosen(c.project, Object.keys(scale), !o.has("--no-deps")), { scale, recreate: "never" });
    return 0;
  },
  start: each("start", "Started", (x) => !isUp(x), start),
  stats: function* (c) {
    const o = options(c, "stats");
    chosen(c.project, o.positional);
    const list = containersOf(c.engine, c.project.name, o.positional).filter((x) => o.has("-a", "--all") || isUp(x));
    if (list.length === 0) return 0;
    return yield* stats([...(o.has("--no-stream") ? ["--no-stream"] : []), ...(o.get("--format") ? ["--format", o.get("--format")!] : []), ...list.map((x) => x.name)], c.engine, c.client) as Running;
  },
  stop: each("stop", "Stopped", isUp, ({ engine }, x) => void stopContainer(engine, x.id), true),
  top: (c) => {
    const o = options(c, "top");
    chosen(c.project, o.positional);
    return containersOf(c.engine, c.project.name, o.positional).filter(isUp).map((x) => `${x.name}\n${containerTop([x.id], c.engine, c.client) as string}\n`).join("\n");
  },
  unpause: each("unpause", "Unpaused", (x) => !!x.paused, (c, x) => void unpause([x.name], c.engine, c.client)),
  up,
  wait: waitAll,
};

export const COMPOSE_COMMANDS = [...Object.keys(handlers), "ls", "version"].sort();

/** The projects that have containers, with or without their file. */
const ls = (engine: DockerEngine, args: string[]): string => {
  const o = readOptions("compose ls", args);
  const names = [...new Set(engine.containers.map((c) => c.labels?.[`${LABEL}.project`]).filter(Boolean) as string[])].sort();
  const wanted = o.all("--filter").map((f) => (/^name=/.test(f) ? f.slice(5) : fail(`unknown filter ${f.split("=")[0]}`)));
  const rows = names.map((name) => {
    const list = containersOf(engine, name);
    const states = [...new Set(list.map(stateOf))].sort().map((s) => `${s}(${list.filter((c) => stateOf(c) === s).length})`);
    return { Name: name, up: list.some(isUp), Status: states.join(", "), ConfigFiles: list[0]?.labels?.[`${LABEL}.project.config_files`] ?? "" };
  }).filter((r) => (r.up || o.has("-a", "--all")) && wanted.every((w) => r.Name.includes(w)));
  if (o.has("-q", "--quiet")) return rows.map((r) => r.Name).join("\n");
  if (o.get("--format") === "json") return JSON.stringify(rows.map(({ Name, Status, ConfigFiles }) => ({ Name, Status, ConfigFiles })));
  return table(["NAME", "STATUS", "CONFIG FILES"], rows.map((r) => [r.Name, r.Status, r.ConfigFiles]), 20);
};

/** What can be done with a project by its name alone, without its file. */
const WITHOUT_FILE = new Set(["attach", "cp", "down", "events", "exec", "images", "kill", "logs", "pause", "port", "ps", "restart", "rm", "start", "stats", "stop", "top", "unpause", "wait"]);

/** A project put together from what its containers say of themselves. */
const projectFromLabels = (engine: DockerEngine, name: string): Project | null => {
  const list = containersOf(engine, name);
  const own = (labels?: Record<string, string>) => labels?.[`${LABEL}.project`] === name;
  const networks = engine.networks.filter((n) => own(n.labels)).map((n) => ({ key: n.labels![`${LABEL}.network`], name: n.name, external: false, labels: [], internal: false, attachable: false }));
  const volumes = engine.volumes.filter((v) => own(v.labels)).map((v) => ({ key: v.labels![`${LABEL}.volume`], name: v.name, external: false, labels: [], options: [] }));
  if (list.length + networks.length + volumes.length === 0) return null;
  const services = [...new Map(list.map((x) => [serviceOf(x), x])).values()].map((x): Service => ({ name: serviceOf(x), image: x.image, options: [], ports: x.ports, command: [], networks: [], depends: {}, scale: 1, files: [], profiles: [], tty: false }));
  return { name, dir: "", file: "", services, disabled: [], networks, volumes, warnings: [], model: {}, vars: {} };
};

export const compose: DockerCommandFunction = function* (args, engine, client) {
  const global = parseOptions("compose", args, {
    value: ["-f", "--file", "-p", "--project-name", "--profile", "--env-file", "--project-directory", "--progress", "--ansi", "--parallel"], bool: ["--compatibility", "-h", "--all-resources"], missing: ["--dry-run"], stopAtPositional: true,
  });
  const [sub, ...rest] = global.positional;
  const { io, session } = client;
  if (!sub || sub === "help" || global.has("-h")) {
    io.write([out(COMPOSE_HELP)]);
    return 0;
  }
  if (sub === "version") {
    const o = readOptions("compose version", rest);
    io.write([out(o.has("--short") ? VERSION : o.get("-f", "--format") === "json" ? `{"version":"v${VERSION}"}` : `Docker Compose version v${VERSION}`)]);
    return 0;
  }
  if (sub === "ls") {
    io.write([out(ls(engine, rest))]);
    return 0;
  }
  if (["watch", "publish", "alpha", "convert"].includes(sub) && sub !== "convert") notSimulated(`docker compose ${sub}`);
  const handler = Object.hasOwn(handlers, sub) ? handlers[sub] : sub === "convert" ? config : fail(`unknown docker command: "compose ${sub}"\n\nRun 'docker compose --help' for more information`);
  readOptions(`compose ${sub}`, rest, ["exec", "run"].includes(sub));
  const dir = global.get("--project-directory");
  const name = global.get("-p", "--project-name");
  if (name !== undefined && projectName(name) !== name) fail(`invalid project name "${name}": must consist only of lowercase alphanumeric characters, hyphens, and underscores as well as start with a letter or number`);
  const o: ComposeOptions = { files: global.all("-f", "--file"), project: name, profiles: global.all("--profile"), envFiles: global.all("--env-file"), dir: dir === undefined ? undefined : session.resolvePath(dir) };
  let project: Project;
  try {
    project = loadProject(session, o);
  } catch (e) {
    const known = e instanceof DockerError && /^no configuration file/.test(e.message) && name !== undefined && WITHOUT_FILE.has(sub) ? projectFromLabels(engine, name) : null;
    if (!known) throw e;
    project = known;
  }
  const c: Context = { project, engine, client, args: rest, board: new Board(client) };
  for (const w of project.warnings) warn(c, w);
  try {
    const answer = handler(c);
    if (typeof answer === "object") return yield* answer;
    c.board.finish();
    if (answer) io.write([out(answer)]);
    return 0;
  } catch (e) {
    c.board.finish();
    if (e instanceof DockerError && e.message) {
      io.write([err(e.message), ...(e.note ? [note(e.note)] : [])]);
      return e.code ?? 1;
    }
    throw e;
  } finally {
    c.board.finish();
  }
};
