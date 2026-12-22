/**
 * `docker compose`: the containers, networks and volumes of a compose.yaml,
 * made with the same commands someone would type one by one.
 */
import type { DockerEngine } from "@/lib/DockerEngine";
import { ANSI } from "@/lib/ansi";
import { Input, Interrupt, nowhere, ProcessIO, rawText, Running } from "@/lib/process";
import { toYaml } from "@/lib/yaml";
import type { DockerContainer, LogEntry } from "@/types/types";
import { err, info, note, out } from "@/commands/linux/util";
import { build } from "./build";
import { ComposeOptions, fingerprint, loadProject, Project, projectName, Service } from "./composeFile";
import { commandText, create, createdText, exec, isUp, run as runContainer, startContainer, stateOf, statusText, stopContainer, top as containerTop } from "./containers";
import { removeVolumeFiles } from "./files";
import { ensureImage } from "./images";
import { network, volume } from "./objects";
import { forget } from "./runtime";
import { formatRows } from "./template";
import { ask, Client, DockerCommandFunction, DockerError, fail, findImage, newId, parseOptions, ParsedOptions, parseRef, portString, shortId, table } from "./util";

const LABEL = "com.docker.compose";
const COLORS = [ANSI.cyan, ANSI.yellow, ANSI.green, ANSI.magenta, ANSI.blue, ANSI.brightCyan, ANSI.brightGreen];

interface Context {
  project: Project;
  engine: DockerEngine;
  client: Client;
  /** Words after the subcommand. */
  args: string[];
}

/** Progress goes to standard error, like the real one. */
const say = ({ client }: Context, text: string) => client.io.write([info(text)]);
const done = (c: Context, kind: string, name: string, what: string) => say(c, ` ✔ ${kind} ${name}  ${what}`);
const running = (c: Context, n: number) => n > 0 && say(c, `[+] Running ${n}/${n}`);

const serviceOf = (c: DockerContainer) => c.labels?.[`${LABEL}.service`] ?? "";
const numberOf = (c: DockerContainer) => Number(c.labels?.[`${LABEL}.container-number`] ?? 1);
/** "web-1": how the logs call it. */
const shortName = (project: string, c: DockerContainer) => (c.name.startsWith(`${project}-`) ? c.name.slice(project.length + 1) : c.name);

const containersOf = (engine: DockerEngine, project: string, services?: string[]): DockerContainer[] =>
  engine.containers
    .filter((c) => c.labels?.[`${LABEL}.project`] === project && !c.labels[`${LABEL}.oneoff`] && (!services?.length || services.includes(serviceOf(c))))
    .sort((a, b) => serviceOf(a).localeCompare(serviceOf(b)) || numberOf(a) - numberOf(b));

/** The services someone named, or all of them. */
const chosen = (project: Project, names: string[], withNeeds = false): Service[] => {
  const wanted = new Set(names);
  for (const n of names) if (!project.services.some((s) => s.name === n)) fail(`no such service: ${n}`);
  if (withNeeds) for (const s of [...project.services].reverse()) if (wanted.has(s.name)) Object.keys(s.depends).forEach((d) => wanted.add(d));
  return names.length === 0 ? project.services : project.services.filter((s) => wanted.has(s.name));
};

/** Handlers written for `docker X` say "docker: " first, and "See docker X --help". */
const quietly = <T>(work: () => T): T => {
  try {
    return work();
  } catch (e) {
    if (e instanceof DockerError) return fail(e.message.replace(/^docker: /, "").replace(/\nSee 'docker [\s\S]*$/, ""));
    throw e;
  }
};

const silent = (io: ProcessIO): ProcessIO => ({ ...io, in: new Input(""), out: nowhere, err: nowhere, write: () => {} });

// ---- Images -----------------------------------------------------------------------

function* buildServices(c: Context, services: Service[], options: string[] = []): Running<void> {
  for (const s of services) {
    const b = s.build!;
    const file = b.dockerfile && (b.dockerfile.startsWith("/") ? b.dockerfile : `${b.context}/${b.dockerfile}`);
    if (!c.client.session.isDirectory(b.context)) fail(`unable to prepare context: path "${b.context}" not found`);
    yield* build(["-t", s.image, ...(file ? ["-f", file] : []), ...(b.target ? ["--target", b.target] : []), ...b.args.flatMap((a) => ["--build-arg", a]), ...options, b.context], c.engine, c.client) as Running;
    say(c, ` ✔ ${s.name}  Built`);
  }
}

const pullServices = (c: Context, services: Service[]) => {
  const missing = services.filter((s) => !findImage(c.engine, s.image));
  if (missing.length === 0) return;
  say(c, `[+] Pulling ${missing.length}/${missing.length}`);
  for (const s of missing) {
    const { image, err: problem } = ensureImage(c.engine, s.image);
    if (!image) {
      say(c, ` ✘ ${s.name} Error`);
      quietly(() => fail(problem!));
    }
    say(c, ` ✔ ${s.name} Pulled`);
  }
};

// ---- Networks, volumes and containers ------------------------------------------------

const prepare = (c: Context, services: Service[]): { networks: Project["networks"]; volumes: Project["volumes"] } => {
  const { engine, project } = c;
  const used = new Set(services.flatMap((s) => s.networks.map((n) => n.name)));
  const networks = project.networks.filter((n) => used.has(n.name) && !engine.networks.some((x) => x.name === n.name));
  for (const n of networks) if (n.external) fail(`network ${n.name} declared as external, but could not be found`);
  const mounted = new Set(services.flatMap((s) => s.options.filter((_, i) => s.options[i - 1] === "-v").map((v) => v.split(":")[0])));
  const volumes = project.volumes.filter((v) => mounted.has(v.name) && !engine.volumes.some((x) => x.name === v.name));
  for (const v of volumes) if (v.external) fail(`external volume "${v.name}" not found`);
  return { networks, volumes };
};

const createContainer = (c: Context, s: Service, n: number): DockerContainer => {
  const { engine, client, project } = c;
  if (s.containerName && s.scale > 1) fail(`WARNING: The "${s.name}" service is using the custom container name "${s.containerName}". Docker requires each container to have a unique name. Remove the custom name to scale the service`);
  const image = findImage(engine, s.image)!;
  const labels = { project: project.name, service: s.name, "container-number": n, "config-hash": fingerprint(s, image.id), "project.config_files": project.file, "project.working_dir": project.dir };
  const id = quietly(() =>
    create([
      ...s.options,
      ...s.ports.flatMap((p) => ["-p", p]),
      "--name", s.containerName ?? `${project.name}-${s.name}-${n}`,
      "--network", s.networks[0].name,
      ...Object.entries(labels).flatMap(([k, v]) => ["-l", `${LABEL}.${k}=${v}`]),
      s.image,
      ...s.command,
    ], engine, client)
  ) as string;
  engine.update(id, { networks: s.networks });
  return engine.containers.find((x) => x.id === id)!;
};

const remove = (engine: DockerEngine, c: DockerContainer, volumes = false) => {
  if (isUp(c)) stopContainer(engine, c.id);
  forget(engine, c.id);
  if (volumes) engine.removeAnonymousVolumes(c);
};

const start = (c: Context, container: DockerContainer) => {
  const now = c.engine.containers.find((x) => x.id === container.id)!;
  const process = startContainer(c.engine, now, { columns: c.client.session.columns });
  if ("problem" in process) {
    if (process.note) c.client.io.write([note(process.note)]);
    return fail(process.problem);
  }
  process.step();
};

/** What `depends_on: condition:` asks for. The check of a healthcheck runs inside the container. */
function* waitFor(c: Context, s: Service): Running<void> {
  const { engine, project, client } = c;
  for (const [name, condition] of Object.entries(s.depends)) {
    const needed = project.services.find((x) => x.name === name);
    for (const container of containersOf(engine, project.name, [name])) {
      const process = engine.processes.get(container.id);
      if (condition === "service_completed_successfully") {
        while (process && process.code === undefined) yield { wait: 200 };
        const code = process?.code ?? container.exitCode ?? 0;
        if (code !== 0) fail(`service "${name}" didn't complete successfully: exit ${code}`);
        done(c, "Container", container.name, "Exited");
      }
      if (condition !== "service_healthy") continue;
      if (!needed?.health) return fail(`dependency failed to start: container ${container.name} has no healthcheck configured`);
      const { test, interval, retries, startPeriod } = needed.health;
      // It does not make anyone wait 30 seconds for the first look.
      const wait = Math.min(interval, 1) * 1000;
      for (let left = retries + Math.ceil((startPeriod * 1000) / wait); ; left--) {
        if (!engine.processes.has(container.id)) fail(`dependency failed to start: container ${container.name} exited (${engine.containers.find((x) => x.id === container.id)?.exitCode ?? 1})`);
        if (((yield* exec([container.name, ...test], engine, { ...client, io: silent(client.io) }) as Running) ?? 0) === 0) break;
        if (left <= 1) fail(`dependency failed to start: container ${container.name} is unhealthy`);
        yield { wait };
      }
      done(c, "Container", container.name, "Healthy");
    }
  }
}

interface UpOptions {
  build?: boolean;
  recreate?: boolean;
  start?: boolean;
  orphans?: boolean;
  scale?: Record<string, number>;
}

/** Make things be as the file says, touching only what is different. */
function* bringUp(c: Context, services: Service[], o: UpOptions = {}): Running<void> {
  const { engine, client, project } = c;
  pullServices(c, services.filter((s) => !s.build));
  yield* buildServices(c, services.filter((s) => s.build && (o.build || !findImage(engine, s.image))));

  const { networks, volumes } = prepare(c, services);
  const known = new Set(project.services.map((s) => s.name));
  const orphans = containersOf(engine, project.name).filter((x) => !known.has(serviceOf(x)));
  if (orphans.length > 0 && !o.orphans) {
    say(c, `WARN[0000] Found orphan containers ([${orphans.map((x) => x.name).join(" ")}]) for this project. If you removed or renamed this service in your compose file, you can run this command with the --remove-orphans flag to clean it up.`);
  }
  for (const s of services) s.scale = o.scale?.[s.name] ?? s.scale;
  running(c, networks.length + volumes.length + services.reduce((n, s) => n + s.scale, 0) + (o.orphans ? orphans.length : 0));
  for (const n of networks) {
    quietly(() => (network(["create", ...(n.driver ? ["-d", n.driver] : []), ...(n.internal ? ["--internal"] : []), ...(n.subnet ? ["--subnet", n.subnet] : []), n.name], engine, client)));
    done(c, "Network", n.name, "Created");
  }
  for (const v of volumes) {
    volume(["create", v.name], engine, client);
    done(c, "Volume", `"${v.name}"`, "Created");
  }
  if (o.orphans) {
    for (const x of orphans) {
      remove(engine, x);
      done(c, "Container", x.name, "Removed");
    }
  }

  for (const s of services) {
    const image = findImage(engine, s.image)!;
    const now = containersOf(engine, project.name, [s.name]);
    for (const extra of now.filter((x) => numberOf(x) > s.scale)) {
      remove(engine, extra);
      done(c, "Container", extra.name, "Removed");
    }
    if (o.start !== false && s.scale > 0) yield* waitFor(c, s);
    for (let n = 1; n <= s.scale; n++) {
      let container = now.find((x) => numberOf(x) === n);
      let what = "Started";
      if (container && (o.recreate || container.labels?.[`${LABEL}.config-hash`] !== fingerprint(s, image.id))) {
        remove(engine, container);
        container = undefined;
        say(c, ` - Container ${s.containerName ?? `${project.name}-${s.name}-${n}`}  Recreated`);
      }
      if (container && isUp(container)) what = "Running";
      else {
        container ??= createContainer(c, s, n);
        if (o.start === false) what = "Created";
        else {
          // It was made, whatever happens when it starts.
          try {
            start(c, container);
          } catch (e) {
            say(c, ` ✘ Container ${container.name}  Error`);
            throw e;
          }
        }
      }
      done(c, "Container", container.name, what);
    }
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
    private readonly o: { color: boolean; prefix: boolean; times?: boolean }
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
      this.last.set(id, all[all.length - 1 - tail]);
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
      return list.map((entry) => ({ container, entry }));
    });
    // In the order it happened, whoever said it.
    fresh.sort((a, b) => a.entry.at - b.entry.at);
    for (const { container, entry } of fresh) {
      const time = this.o.times ? `${new Date(entry.at).toISOString().replace("Z", "000000Z")} ` : "";
      this.c.client.io.out.write(rawText(`${this.prefix(container)}${time}${entry.text.replace(/\n?$/, "\n")}`));
    }
  }
}

const isLive = ({ client: { io } }: Context) => io.interpreter.isLive(io);

/** `up` without -d: show the logs until everything ends or someone presses Ctrl+C. */
function* follow(c: Context, list: DockerContainer[], reader: LogReader, abort: boolean): Running {
  const { engine, client } = c;
  const left = new Set(list.map((x) => x.id));
  const stopAll = () => {
    const up = list.filter((x) => engine.processes.has(x.id) || engine.containers.some((y) => y.id === x.id && y.restarting)).reverse();
    up.forEach((x) => stopContainer(engine, x.id));
    reader.show();
    if (up.length === 0) return;
    say(c, `[+] Stopping ${up.length}/${up.length}`);
    up.forEach((x) => done(c, "Container", x.name, "Stopped"));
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
        if (abort) {
          client.io.write([out("Aborting on container exit...")]);
          stopAll();
          return now.exitCode ?? 0;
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

const options = (c: Context, name: string, bool: string[], value: string[] = [], stopAtPositional = false): ParsedOptions => parseOptions(`compose ${name}`, c.args, { bool, value, stopAtPositional });

const up: Handler = function* (c) {
  const o = options(c, "up", ["-d", "--detach", "--build", "--force-recreate", "--no-deps", "--remove-orphans", "--no-start", "--no-build", "--abort-on-container-exit", "--no-color", "--no-log-prefix", "--quiet-pull", "--wait"], ["--scale", "-t", "--timeout", "--pull"]);
  const { engine, project } = c;
  const services = chosen(project, o.positional, !o.has("--no-deps"));
  const scale = Object.fromEntries(
    o.all("--scale").map((s) => {
      const m = s.match(/^(.+)=(\d+)$/) ?? fail(`invalid --scale option "${s}". Should be SERVICE=NUM`);
      chosen(project, [m[1]]);
      return [m[1], Number(m[2])];
    })
  );
  // What they said before today is for `logs`.
  const before = new Map(containersOf(engine, project.name).map((x) => [x.id, x.logs?.[x.logs.length - 1]]));
  yield* bringUp(c, services, { build: o.has("--build"), recreate: o.has("--force-recreate"), orphans: o.has("--remove-orphans"), start: !o.has("--no-start"), scale });
  if (o.has("-d", "--detach", "--no-start", "--wait")) return 0;

  const names = (o.positional.length > 0 ? services.filter((s) => o.positional.includes(s.name)) : services).map((s) => s.name);
  const list = containersOf(engine, project.name, names);
  c.client.io.write([out(`Attaching to ${list.map((x) => shortName(project.name, x)).join(", ")}`)]);
  const reader = new LogReader(c, list, { color: isLive(c) && !o.has("--no-color"), prefix: !o.has("--no-log-prefix") });
  reader.after(before);
  return yield* follow(c, list, reader, o.has("--abort-on-container-exit"));
};

const down: Handler = (c) => {
  const o = options(c, "down", ["-v", "--volumes", "--remove-orphans"], ["--rmi", "-t", "--timeout"]);
  const { engine, project } = c;
  const known = new Set(project.services.map((s) => s.name));
  const order = project.services.map((s) => s.name);
  const list = containersOf(engine, project.name)
    .filter((x) => known.has(serviceOf(x)) || o.has("--remove-orphans"))
    .sort((a, b) => order.indexOf(serviceOf(b)) - order.indexOf(serviceOf(a)));
  const volumes = o.has("-v", "--volumes") ? project.volumes.filter((v) => !v.external && engine.volumes.some((x) => x.name === v.name)) : [];
  const networks = project.networks.filter((n) => !n.external && engine.networks.some((x) => x.name === n.name));
  const rmi = o.get("--rmi");
  if (rmi !== undefined && !["all", "local"].includes(rmi)) fail(`invalid value for --rmi: "${rmi}"`);
  const images = rmi ? project.services.filter((s) => (rmi === "all" || s.image === `${project.name}-${s.name}`) && findImage(engine, s.image)) : [];
  if (list.length + volumes.length + networks.length + images.length === 0) return say(c, `Warning: No resource found to remove for project "${project.name}".`);

  running(c, list.length + volumes.length + networks.length + images.length);
  for (const x of list) {
    remove(engine, x, o.has("-v", "--volumes"));
    done(c, "Container", x.name, "Removed");
  }
  for (const s of images) {
    const r = parseRef(s.image);
    engine.setImages(engine.images.filter((i) => !(i.repository === r.repository && i.tag === r.tag)));
    done(c, "Image", `${r.repository}:${r.tag}`, "Removed");
  }
  for (const v of volumes) {
    engine.volumes = engine.volumes.filter((x) => x.name !== v.name);
    removeVolumeFiles(engine, v.name);
    done(c, "Volume", v.name, "Removed");
  }
  for (const n of networks) {
    if (engine.containers.some((x) => isUp(x) && x.networks?.some((a) => a.name === n.name))) {
      say(c, ` ! Network ${n.name}  Resource is still in use`);
      continue;
    }
    engine.networks = engine.networks.filter((x) => x.name !== n.name);
    done(c, "Network", n.name, "Removed");
  }
};

const PS_HEADERS = { ID: "CONTAINER ID", Name: "NAME", Image: "IMAGE", Command: "COMMAND", Service: "SERVICE", RunningFor: "CREATED", Status: "STATUS", State: "STATE", Ports: "PORTS" };

const ps: Handler = (c) => {
  const o = options(c, "ps", ["-a", "--all", "-q", "--quiet", "--services", "--no-trunc"], ["--format", "--status", "--filter"]);
  chosen(c.project, o.positional);
  const status = o.all("--status");
  const list = containersOf(c.engine, c.project.name, o.positional).filter((x) => (status.length > 0 ? status.includes(stateOf(x)) : o.has("-a", "--all") || isUp(x)));
  if (o.has("--services")) return [...new Set(list.map(serviceOf))].join("\n");
  if (o.has("-q", "--quiet")) return list.map((x) => x.id).join("\n");
  const rows = list.map((x) => ({
    ID: shortId(x.id), Name: x.name, Image: x.image, Command: commandText(x, o.has("--no-trunc")), Service: serviceOf(x), RunningFor: createdText(x),
    Status: statusText(x), State: stateOf(x), Ports: x.status === "running" ? x.ports.map(portString).join(", ") : "",
  }));
  const format = o.get("--format");
  return formatRows(!format || format === "table" ? "table {{.Name}}\t{{.Image}}\t{{.Command}}\t{{.Service}}\t{{.RunningFor}}\t{{.Status}}\t{{.Ports}}" : format, rows, PS_HEADERS);
};

const logs: Handler = function* (c) {
  const o = options(c, "logs", ["-f", "--follow", "-t", "--timestamps", "--no-color", "--no-log-prefix"], ["-n", "--tail", "--since", "--until"]);
  chosen(c.project, o.positional);
  const list = containersOf(c.engine, c.project.name, o.positional);
  const reader = new LogReader(c, list, { color: isLive(c) && !o.has("--no-color"), prefix: !o.has("--no-log-prefix"), times: o.has("-t", "--timestamps") });
  const tail = o.get("-n", "--tail");
  if (tail !== undefined && tail !== "all") reader.skip(Number(tail) || 0);
  reader.show();
  while (o.has("-f", "--follow") && list.some((x) => c.engine.containers.some((y) => y.id === x.id && isUp(y)))) {
    yield { wait: 200 };
    reader.show();
  }
  return 0;
};

/** stop, start, restart, kill: the same for each container, and say so. */
const each = (name: string, what: string, wanted: (x: DockerContainer) => boolean, fn: (c: Context, x: DockerContainer) => void, reverse = false): Handler =>
  (c) => {
    const o = options(c, name, ["--no-deps"], ["-t", "--timeout", "-s", "--signal"]);
    chosen(c.project, o.positional);
    const all = containersOf(c.engine, c.project.name, o.positional);
    if (all.length === 0 && name !== "stop" && name !== "kill") fail(`service "${o.positional[0] ?? c.project.services[0].name}" has no container to start`);
    const order = c.project.services.map((s) => s.name);
    const list = all.filter(wanted).sort((a, b) => (order.indexOf(serviceOf(a)) - order.indexOf(serviceOf(b))) * (reverse ? -1 : 1));
    running(c, list.length);
    for (const x of list) {
      fn(c, x);
      done(c, "Container", x.name, what);
    }
  };

const rm: Handler = function* (c) {
  const o = options(c, "rm", ["-f", "--force", "-s", "--stop", "-v", "--volumes"]);
  chosen(c.project, o.positional);
  const list = containersOf(c.engine, c.project.name, o.positional).filter((x) => o.has("-s", "--stop") || !isUp(x));
  if (list.length === 0) {
    say(c, "No stopped containers");
    return 0;
  }
  if (!o.has("-f", "--force") && !(yield* ask(c.client.io, `? Going to remove ${list.map((x) => x.name).join(", ")} (y/N) `))) return 0;
  running(c, list.length);
  for (const x of list) {
    remove(c.engine, x, o.has("-v", "--volumes"));
    done(c, "Container", x.name, "Removed");
  }
  return 0;
};

/** -it, when there is someone to type. */
const terminal = (c: Context, off: boolean): string[] => (!off && !c.client.io.in && isLive(c) ? ["-it"] : c.client.io.in ? ["-i"] : []);
const flags = (o: ParsedOptions, ...names: [string, string][]) => names.flatMap(([short, long]) => o.all(short, long).flatMap((v) => [short, v]));

const execIn: Handler = function* (c) {
  const o = options(c, "exec", ["-T", "--no-TTY", "-d", "--detach", "--privileged", "-i", "--interactive", "-t", "--tty"], ["-e", "--env", "-u", "--user", "-w", "--workdir", "--index"], true);
  const [service, ...command] = o.positional;
  if (command.length === 0) fail('"docker compose exec" requires at least 2 arguments.\nSee \'docker compose exec --help\'.\n\nUsage:  docker compose exec [OPTIONS] SERVICE COMMAND [ARGS...]');
  chosen(c.project, [service]);
  const index = Number(o.get("--index") ?? 1);
  const container = containersOf(c.engine, c.project.name, [service]).filter(isUp).find((x, i) => (o.get("--index") ? numberOf(x) === index : i === 0)) ?? fail(`service "${service}" is not running`);
  const detach = o.has("-d", "--detach");
  return yield* exec([...(detach ? ["-d"] : terminal(c, o.has("-T", "--no-TTY"))), ...flags(o, ["-e", "--env"], ["-u", "--user"], ["-w", "--workdir"]), container.name, ...command], c.engine, c.client) as Running;
};

const runOnce: Handler = function* (c) {
  const o = options(c, "run", ["--rm", "-d", "--detach", "-T", "--no-TTY", "--no-deps", "--build", "-P", "--service-ports", "-i", "--interactive"], ["-e", "--env", "-u", "--user", "-w", "--workdir", "--name", "--entrypoint", "-p", "--publish", "-v", "--volume"], true);
  const [service, ...command] = o.positional;
  if (!service) fail('"docker compose run" requires at least 1 argument.\nSee \'docker compose run --help\'.\n\nUsage:  docker compose run [OPTIONS] SERVICE [COMMAND] [ARGS...]');
  const [s] = chosen(c.project, [service]);
  const needs = o.has("--no-deps") ? [] : chosen(c.project, [service], true).filter((x) => x !== s);
  if (needs.length > 0) yield* bringUp(c, needs);
  pullServices(c, s.build ? [] : [s]);
  if (s.build && (o.has("--build") || !findImage(c.engine, s.image))) yield* buildServices(c, [s]);
  const { networks, volumes } = prepare(c, [s]);
  for (const n of networks) {
    network(["create", n.name], c.engine, c.client);
    done(c, "Network", n.name, "Created");
  }
  for (const v of volumes) volume(["create", v.name], c.engine, c.client);
  yield* waitFor(c, s);
  const detach = o.has("-d", "--detach");
  return yield* runContainer([
    ...s.options.filter((f) => f !== "-i" && f !== "-t"),
    ...(o.has("--service-ports", "-P") ? s.ports.flatMap((p) => ["-p", p]) : []),
    ...flags(o, ["-e", "--env"], ["-u", "--user"], ["-w", "--workdir"], ["-p", "--publish"], ["-v", "--volume"]),
    ...(o.get("--entrypoint") ? ["--entrypoint", o.get("--entrypoint")!] : []),
    ...(o.has("--rm") ? ["--rm"] : []),
    ...(detach ? ["-d"] : terminal(c, o.has("-T", "--no-TTY"))),
    "--name", o.get("--name") ?? `${c.project.name}-${service}-run-${newId().slice(0, 12)}`,
    "--network", s.networks[0].name,
    "-l", `${LABEL}.project=${c.project.name}`, "-l", `${LABEL}.service=${service}`, "-l", `${LABEL}.oneoff=True`,
    s.image,
    ...(command.length > 0 ? command : s.command),
  ], c.engine, c.client) as Running;
};

const handlers: Record<string, Handler> = {
  build: function* (c) {
    const o = options(c, "build", ["--no-cache", "--pull", "-q", "--quiet"], ["--build-arg"]);
    const services = chosen(c.project, o.positional).filter((s) => s.build);
    if (services.length === 0) say(c, "WARN[0000] No services to build");
    yield* buildServices(c, services, [...(o.has("--no-cache") ? ["--no-cache"] : []), ...(o.has("-q", "--quiet") ? ["-q"] : []), ...o.all("--build-arg").flatMap((a) => ["--build-arg", a])]);
    return 0;
  },
  config: (c) => {
    const o = options(c, "config", ["--services", "--volumes", "--images", "-q", "--quiet"], ["--format"]);
    if (o.has("-q", "--quiet")) return;
    if (o.has("--services")) return c.project.services.map((s) => s.name).join("\n");
    if (o.has("--images")) return c.project.services.map((s) => s.image).join("\n");
    if (o.has("--volumes")) return c.project.volumes.map((v) => v.name).join("\n");
    return o.get("--format") === "json" ? JSON.stringify(c.project.model, null, 2) : toYaml(c.project.model).trimEnd();
  },
  create: function* (c) {
    const o = options(c, "create", ["--build", "--force-recreate"]);
    yield* bringUp(c, chosen(c.project, o.positional, true), { build: o.has("--build"), recreate: o.has("--force-recreate"), start: false });
    return 0;
  },
  down,
  exec: execIn,
  images: (c) => {
    const o = options(c, "images", ["-q", "--quiet"]);
    const list = containersOf(c.engine, c.project.name, o.positional);
    if (o.has("-q", "--quiet")) return [...new Set(list.map((x) => shortId(x.imageId ?? "")))].join("\n");
    return table(["CONTAINER", "REPOSITORY", "TAG", "IMAGE ID", "SIZE"], list.map((x) => [x.name, parseRef(x.image).repository, parseRef(x.image).tag, shortId(x.imageId ?? ""), findImage(c.engine, x.image)?.size ?? ""]));
  },
  kill: each("kill", "Killed", (x) => x.status === "running", ({ engine }, x) => stopContainer(engine, x.id, "KILL")),
  logs,
  port: (c) => {
    const o = options(c, "port", [], ["--index", "--protocol"]);
    const [service, inside] = o.positional;
    if (!inside) fail('"docker compose port" requires exactly 2 arguments.\nSee \'docker compose port --help\'.');
    chosen(c.project, [service]);
    const [x] = containersOf(c.engine, c.project.name, [service]).filter(isUp);
    if (!x) fail(`no container found for service "${service}"`);
    const found = x.ports.find((p) => p.split(":")[1] === inside) ?? fail(`no port ${inside}/tcp for container ${x.name}`);
    return `0.0.0.0:${found.split(":")[0]}`;
  },
  ps,
  pull: (c) => {
    const o = options(c, "pull", ["-q", "--quiet", "--ignore-buildable"]);
    pullServices(c, chosen(c.project, o.positional).filter((s) => !s.build));
  },
  restart: each("restart", "Started", () => true, (c, x) => {
    if (isUp(x)) stopContainer(c.engine, x.id);
    start(c, x);
  }),
  rm,
  run: runOnce,
  start: each("start", "Started", (x) => !isUp(x), start),
  stop: each("stop", "Stopped", isUp, ({ engine }, x) => stopContainer(engine, x.id), true),
  top: (c) => {
    const o = options(c, "top", []);
    return containersOf(c.engine, c.project.name, o.positional).filter(isUp).map((x) => `${x.name}\n${containerTop([x.id], c.engine, c.client) as string}\n`).join("\n");
  },
  up,
};

export const COMPOSE_COMMANDS = [...Object.keys(handlers), "ls", "version"].sort();
export const COMPOSE_HELP = `Usage:  docker compose [OPTIONS] COMMAND

Define and run multi-container applications with Docker

Options:
      --env-file string            Specify an alternate environment file
  -f, --file string                Compose configuration files
      --profile string             Specify a profile to enable
      --project-directory string   Specify an alternate working directory
  -p, --project-name string        Project name

Commands:
  build       Build or rebuild services
  config      Show the file as Compose reads it
  create      Create containers for a service
  down        Stop and remove containers and networks
  exec        Execute a command in a running container
  images      List images used by the created containers
  kill        Force stop service containers
  logs        View output from containers
  ls          List running compose projects
  port        Print the public port for a port binding
  ps          List containers
  pull        Pull service images
  restart     Restart service containers
  rm          Remove stopped service containers
  run         Run a one-off command on a service
  start       Start services
  stop        Stop services
  top         Display the running processes
  up          Create and start containers
  version     Show the Docker Compose version information`;

/** The projects that have containers, with or without their file. */
const ls = (engine: DockerEngine, args: string[]): string => {
  const o = parseOptions("compose ls", args, { bool: ["-a", "--all", "-q", "--quiet"] });
  const names = [...new Set(engine.containers.map((c) => c.labels?.[`${LABEL}.project`]).filter(Boolean) as string[])].sort();
  const rows = names.map((name) => {
    const list = containersOf(engine, name);
    const states = [...new Set(list.map(stateOf))].map((s) => `${s}(${list.filter((c) => stateOf(c) === s).length})`);
    return { name, up: list.some(isUp), row: [name, states.join(", "), list[0]?.labels?.[`${LABEL}.project.config_files`] ?? ""] };
  }).filter((r) => r.up || o.has("-a", "--all"));
  return o.has("-q", "--quiet") ? rows.map((r) => r.name).join("\n") : table(["NAME", "STATUS", "CONFIG FILES"], rows.map((r) => r.row));
};

export const compose: DockerCommandFunction = function* (args, engine, client) {
  const global = parseOptions("compose", args, { value: ["-f", "--file", "-p", "--project-name", "--profile", "--env-file", "--project-directory", "--progress", "--ansi"], bool: ["--compatibility", "-h"], stopAtPositional: true });
  const [sub, ...rest] = global.positional;
  const { io, session } = client;
  if (!sub || sub === "help") {
    io.write([out(COMPOSE_HELP)]);
    return 0;
  }
  if (sub === "version") {
    io.write([out(rest.includes("--short") ? "2.23.0" : "Docker Compose version v2.23.0")]);
    return 0;
  }
  if (sub === "ls") {
    io.write([out(ls(engine, rest))]);
    return 0;
  }
  const handler = Object.hasOwn(handlers, sub) ? handlers[sub] : undefined;
  if (!handler) {
    io.write([err(`unknown docker command: "compose ${sub}"`), ...(sub === "watch" ? [note("(watch is not part of this playground: `docker compose up --build` rebuilds what changed)")] : [])]);
    return 1;
  }
  const dir = global.get("--project-directory");
  const name = global.get("-p", "--project-name");
  if (name !== undefined && projectName(name) !== name) fail(`invalid project name "${name}": must consist only of lowercase alphanumeric characters, hyphens, and underscores as well as start with a letter or number`);
  const o: ComposeOptions = { files: global.all("-f", "--file"), project: name, profiles: global.all("--profile"), envFile: global.get("--env-file"), dir: dir === undefined ? undefined : session.resolvePath(dir) };
  const project = loadProject(session, o);
  const c: Context = { project, engine, client, args: rest };
  for (const w of project.warnings) say(c, `WARN[0000] ${w}`);
  const answer = handler(c);
  if (typeof answer === "object") return yield* answer;
  if (answer) io.write([out(answer)]);
  return 0;
};
