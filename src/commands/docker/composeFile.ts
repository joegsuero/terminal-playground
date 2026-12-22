/** compose.yaml: finding it, reading it, and what each service means for `docker create`. */
import type { ShellSession } from "@/lib/ShellSession";
import { isMap, parseYaml, Yaml, YamlError } from "@/lib/yaml";
import type { HealthOptions } from "@/types/types";
import { interpolate, readEnvFile, Vars } from "./composeVars";
import { words } from "./dockerfile";
import { fail, notSimulated, parseDuration, stableId } from "./util";

type Map = { [key: string]: Yaml };

/** A text a container gets as a file (a secret or a config). */
export interface FileFor {
  target: string;
  content: string;
}

export interface Service {
  name: string;
  image: string;
  build?: { context: string; dockerfile?: string; inline?: string; target?: string; args: string[]; labels: string[]; secrets: string[] };
  /** Options for `docker create`, without the name and the ports. */
  options: string[];
  ports: string[];
  command: string[];
  networks: { name: string; aliases: string[]; ip?: string; fixed?: boolean }[];
  /** Service -> what has to be true before this one starts. */
  depends: Record<string, string>;
  scale: number;
  containerName?: string;
  healthcheck?: HealthOptions;
  /** Files that are not files of the host. */
  files: FileFor[];
  profiles: string[];
  pull?: string;
  tty: boolean;
}

interface Resource {
  /** How the file calls it. */
  key: string;
  name: string;
  external: boolean;
  labels: string[];
  driver?: string;
}

export interface Project {
  name: string;
  dir: string;
  file: string;
  services: Service[];
  /** Services of a profile nobody asked for. */
  disabled: Service[];
  networks: (Resource & { internal: boolean; attachable: boolean; subnet?: string; gateway?: string })[];
  volumes: (Resource & { options: string[] })[];
  warnings: string[];
  /** The file as Compose understands it, for `compose config`. */
  model: Map;
  /** The variables that could be used in it. */
  vars: Vars;
}

export interface ComposeOptions {
  files: string[];
  project?: string;
  profiles: string[];
  envFiles: string[];
  dir?: string;
}

const FILES = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"];

const SERVICE_KEYS = new Set(
  ("annotations attach blkio_config build cap_add cap_drop cgroup command configs container_name cpu_count cpu_period cpu_quota cpu_shares cpus cpuset credential_spec depends_on deploy develop device_cgroup_rules devices dns dns_opt dns_search " +
    "domainname entrypoint env_file environment expose extends external_links extra_hosts group_add healthcheck hostname image init ipc isolation labels links logging mac_address mem_limit mem_reservation " +
    "mem_swappiness memswap_limit network_mode networks oom_kill_disable oom_score_adj pid pids_limit platform ports privileged profiles pull_policy read_only restart runtime scale secrets security_opt " +
    "shm_size stdin_open stop_grace_period stop_signal storage_opt sysctls tmpfs tty ulimits user userns_mode uts volumes volumes_from working_dir").split(" ")
);
const TOP_KEYS = new Set(["name", "version", "services", "networks", "volumes", "configs", "secrets", "include"]);

const invalid = (why: string): never => fail(`${why}: invalid compose project`);

const list = (value: Yaml | undefined): string[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value.map(String) : [String(value)]);
/** A list that may also be written as a map: environment, labels, args. */
const pairs = (value: Yaml | undefined): string[] => (isMap(value) ? Object.entries(value).map(([k, v]) => (v === null ? k : `${k}=${v}`)) : list(value));
const mapOf = (value: Yaml | undefined): Record<string, string | null> => (isMap(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, v === null ? null : String(v)])) : Object.fromEntries(list(value).map((e) => (e.includes("=") ? [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)] : [e, null]))));
const isTrue = (value: Yaml | undefined) => value === true || value === "true";

/** command: a list of words, or a line that is split like the shell does, but not run by it. */
const argv = (value: Yaml | undefined): string[] => (typeof value === "string" ? words(value) : list(value));

const seconds = (value: Yaml | undefined): number | undefined => {
  if (value === undefined || value === null) return undefined;
  const ms = parseDuration(String(value)) ?? fail(`time: ${/^\d+$/.test(String(value)) ? "missing unit in" : "invalid"} duration "${value}"`);
  return ms / 1000;
};

const targetOf = (volume: Yaml) => (isMap(volume) ? String(volume.target) : String(volume).split(":")[1] ?? String(volume));

/** Lists that add up when a second file has them too. */
const ADDED = new Set(["expose", "env_file", "dns", "dns_search", "cap_add", "cap_drop", "extra_hosts", "security_opt", "secrets", "configs", "profiles", "tmpfs", "devices", "group_add"]);

/** A second file goes on top of the first: maps join, some lists add up, the rest is replaced. */
const merge = (base: Yaml, over: Yaml, key = ""): Yaml => {
  if (["environment", "labels", "args", "sysctls"].includes(key)) return { ...mapOf(base), ...mapOf(over) };
  if (["depends_on", "networks"].includes(key) && (Array.isArray(base) || Array.isArray(over))) {
    const asMap = (v: Yaml): Map => (isMap(v) ? v : Object.fromEntries(list(v).map((n) => [n, key === "depends_on" ? { condition: "service_started" } : null])));
    return { ...asMap(base), ...asMap(over) };
  }
  if (isMap(base) && isMap(over)) return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(over)])].map((k) => [k, k in base && k in over ? merge(base[k], over[k], k) : k in over ? over[k] : base[k]]));
  if (key === "volumes" && Array.isArray(base) && Array.isArray(over)) return [...base.filter((v) => !over.some((w) => targetOf(w) === targetOf(v))), ...over];
  if (key === "ports" && Array.isArray(base) && Array.isArray(over)) return [...base.filter((p) => !over.some((q) => JSON.stringify(q) === JSON.stringify(p))), ...over];
  if (ADDED.has(key)) return [...new Set([...(Array.isArray(base) ? base : [base]), ...(Array.isArray(over) ? over : [over])])];
  return over;
};

const parent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const RELATIVE = /^(\.{1,2}(\/|$)|~)/;

/** The paths of a file of another folder, as seen from anywhere. */
const rebase = (services: Map, dir: string): Map => {
  const at = (p: Yaml): Yaml => (typeof p === "string" && !p.startsWith("/") && !/^\w+:\/\//.test(p) ? `${dir}/${p}` : p);
  return Object.fromEntries(
    Object.entries(services).map(([key, s]) => {
      if (!isMap(s)) return [key, s];
      const copy: Map = { ...s };
      if (typeof s.build === "string") copy.build = at(s.build);
      else if (isMap(s.build)) copy.build = { ...s.build, context: at(s.build.context ?? ".") };
      if (s.env_file !== undefined) copy.env_file = (Array.isArray(s.env_file) ? s.env_file : [s.env_file]).map((f) => (isMap(f) ? { ...f, path: at(f.path) } : at(f)));
      if (Array.isArray(s.volumes)) copy.volumes = s.volumes.map((v) => (typeof v === "string" && RELATIVE.test(v) ? `${dir}/${v}` : v));
      return [key, copy];
    })
  );
};

/** Reads the files of a project, with what they include and extend. */
class Reader {
  readonly warnings: string[] = [];
  readonly blank = new Set<string>();

  constructor(
    private readonly session: ShellSession,
    private readonly vars: Vars
  ) {}

  text(path: string): string {
    const text = this.session.readForRedirect(path);
    return "error" in text ? fail(`open ${path}: ${text.error.toLowerCase()}`) : text.content;
  }

  /** One file, with its variables replaced. */
  file(path: string): Map {
    let one: Yaml;
    try {
      one = parseYaml(this.text(path));
    } catch (e) {
      if (e instanceof YamlError) return fail(e.message);
      throw e;
    }
    if (one === null) return fail("empty compose file");
    if (!isMap(one)) return fail("top-level object must be a mapping");
    if ("version" in one) this.warnings.push(`${path}: the attribute \`version\` is obsolete, it will be ignored, please remove it to avoid potential confusion`);
    let model = interpolate(one, this.vars, (name) => this.blank.add(name)) as Map;
    if (isMap(model.services)) {
      const services = model.services;
      model.services = Object.fromEntries(Object.entries(services).map(([key, s]) => [key, this.extended(services, key, s, path, [])]));
    }
    for (const x of (Array.isArray(model.include) ? model.include : list(model.include)) as Yaml[]) {
      for (const p of list(isMap(x) ? x.path : x)) {
        const at = p.startsWith("/") ? p : `${parent(path)}/${p}`;
        const other = this.file(this.session.resolvePath(at));
        model = merge({ ...other, services: rebase((other.services ?? {}) as Map, parent(this.session.resolvePath(at))) }, model) as Map;
      }
    }
    delete model.include;
    return model;
  }

  /** A service on top of the one it extends. */
  private extended(services: Map, key: string, s: Yaml, file: string, seen: string[]): Yaml {
    if (!isMap(s) || s.extends === undefined || s.extends === null) return s;
    if (seen.includes(key)) fail(`Circular reference:\n  ${key} in ${file}`);
    const from = isMap(s.extends) ? s.extends : { service: s.extends };
    const other = from.file === undefined ? undefined : this.session.resolvePath(`${parent(file)}/${from.file}`);
    const source = other ? rebase((this.file(other).services ?? {}) as Map, parent(other)) : services;
    const name = String(from.service);
    if (!isMap(source[name])) fail(`cannot extend service "${key}" in ${file}: service "${name}" not found${other ? ` in ${other}` : ""}`);
    const base = this.extended(source, name, source[name], other ?? file, [...seen, key]);
    return merge(base, Object.fromEntries(Object.entries(s).filter(([k]) => k !== "extends")));
  }
}

const findFiles = (session: ShellSession, o: ComposeOptions, vars: Vars): string[] => {
  const asked = o.files.length > 0 ? o.files : vars.COMPOSE_FILE ? vars.COMPOSE_FILE.split(":") : [];
  if (asked.length > 0) {
    return asked.map((f) => {
      const path = session.resolvePath(f);
      if (!session.vfs.exists(path)) fail(`open ${path}: no such file or directory`);
      return path;
    });
  }
  // The folder you are in, or the nearest one above that has it.
  for (let dir = o.dir ?? session.cwd; ; dir = parent(dir)) {
    const found = FILES.map((f) => `${dir === "/" ? "" : dir}/${f}`).find((f) => session.vfs.exists(f));
    if (found) {
      const override = ["yaml", "yml"].map((ext) => found.replace(/\.ya?ml$/, `.override.${ext}`)).find((f) => session.vfs.exists(f));
      return override ? [found, override] : [found];
    }
    if (dir === "/") return fail("no configuration file provided: not found");
  }
};

export const projectName = (name: string) => name.toLowerCase().replace(/[^a-z0-9_-]/g, "").replace(/^[_-]+/, "");

/** "127.0.0.1:8080:80/udp" -> how `compose config` writes it. */
const longPort = (key: string, p: Yaml): Map => {
  if (isMap(p)) return { mode: "ingress", ...p, ...(p.published !== undefined && { published: String(p.published) }), protocol: p.protocol ?? "tcp" };
  const m = String(p).match(/^(?:(\d+(?:\.\d+){3}):)?(?:([\d-]*):)?([\d-]+)(?:\/(tcp|udp))?$/) ?? fail(`services.${key}.ports: invalid containerPort: ${p}`);
  return { mode: "ingress", ...(m[1] && { host_ip: m[1] }), target: /^\d+$/.test(m[3]) ? Number(m[3]) : m[3], ...(m[2] && { published: m[2] }), protocol: m[4] ?? "tcp" };
};

const sorted = (map: Map): Map => Object.fromEntries(Object.entries(map).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));

export const loadProject = (session: ShellSession, o: ComposeOptions): Project => {
  const files = findFiles(session, o, session.envVars);
  const dir = o.dir ?? parent(files[0]);
  const at = (path: string) => session.resolvePath(/^[/~]/.test(path) ? path : `${dir}/${path}`);

  let dotenv: Record<string, string> = {};
  for (const f of o.envFiles.length > 0 ? o.envFiles.map((f) => session.resolvePath(f)) : [`${dir}/.env`]) {
    if (session.vfs.exists(f)) {
      const text = session.readForRedirect(f);
      if ("content" in text) dotenv = { ...dotenv, ...readEnvFile(text.content, { ...dotenv, ...session.envVars }) };
    } else if (o.envFiles.length > 0) fail(`couldn't find env file: ${f}`);
  }
  const vars: Vars = { ...dotenv, ...session.envVars };
  const reader = new Reader(session, vars);
  let model: Yaml = {};
  for (const f of files) model = merge(model, reader.file(f));
  const warnings = [...[...reader.blank].map((name) => `The "${name}" variable is not set. Defaulting to a blank string.`), ...reader.warnings];

  const file = files[0];
  const top = model as Map;
  const wrong = (why: string) => fail(`validating ${file}: ${why}`);
  for (const key of Object.keys(top)) if (!TOP_KEYS.has(key) && !key.startsWith("x-")) wrong(`(root) Additional property ${key} is not allowed`);
  if (top.services !== undefined && !isMap(top.services)) wrong("services must be a mapping");
  const services = (top.services ?? {}) as Map;
  if (Object.keys(services).length === 0) fail("no service selected");
  const name = projectName(String(o.project ?? vars.COMPOSE_PROJECT_NAME ?? top.name ?? dir.split("/").pop() ?? "")) || fail("project name must not be empty");

  type Kind = "networks" | "volumes" | "secrets" | "configs";
  const declared = (kind: Kind): Map => (isMap(top[kind]) ? (top[kind] as Map) : {});
  const own = (kind: Kind, key: string): Map => (isMap(declared(kind)[key]) ? (declared(kind)[key] as Map) : {});
  const real = (kind: Kind, key: string): string => (typeof own(kind, key).name === "string" ? String(own(kind, key).name) : isTrue(own(kind, key).external) ? key : `${name}_${key}`);
  const used = { networks: new Set<string>(), volumes: new Set<string>(), secrets: new Set<string>(), configs: new Set<string>() };

  /** What a secret or a config holds: a file of the host, or a text. */
  const material = (kind: "secrets" | "configs", key: string, service: string): { path: string } | { content: string } => {
    const one = kind.slice(0, -1);
    if (!(key in declared(kind))) invalid(`service "${service}" refers to undefined ${one} ${key}`);
    used[kind].add(key);
    const x = own(kind, key);
    if (x.content !== undefined) return { content: String(x.content) };
    if (x.environment !== undefined) return { content: vars[String(x.environment)] ?? fail(`environment variable "${x.environment}" required by ${one} "${key}" is not set`) };
    if (x.file !== undefined) return { path: at(String(x.file)) };
    return fail(isTrue(x.external) ? `unsupported external ${one} ${key}` : `${one} ${key} must declare either \`file\` or \`environment\``);
  };

  const readService = (key: string, s: Map): { service: Service; config: Map } => {
    const where = `services.${key}`;
    for (const k of Object.keys(s)) if (!SERVICE_KEYS.has(k) && !k.startsWith("x-")) wrong(`${where} additional properties '${k}' not allowed`);
    if (s.image === undefined && s.build === undefined) invalid(`service "${key}" has neither an image nor a build context specified`);
    for (const k of ["ports", "volumes", "expose", "cap_add", "cap_drop"]) if (s[k] !== undefined && s[k] !== null && !Array.isArray(s[k])) wrong(`${where}.${k} must be a array`);
    for (const k of ["image", "container_name", "restart", "hostname", "working_dir"]) if (s[k] !== undefined && s[k] !== null && typeof s[k] !== "string") wrong(`${where}.${k} must be a string`);
    if (typeof s.image === "string" && /[:@]$|\s|^$/.test(s.image)) fail(`unable to get image '${s.image}': Error response from daemon: invalid reference format`);
    if (s.volumes_from) notSimulated("volumes_from of Compose");

    const config: Map = {};
    const options: string[] = [];
    const add = (flag: string, value: Yaml | undefined) => value !== undefined && value !== null && options.push(flag, String(value));
    /** One option for each: cap_add, dns... */
    const each = (flag: string, k: string, form: (v: string) => string = (v) => v) => {
      const values = isMap(s[k]) ? Object.entries(s[k] as Map).map(([a, b]) => `${a}=${b}`) : list(s[k]);
      for (const v of values) options.push(flag, form(v));
      if (values.length > 0) config[k] = values.map(form);
    };
    const flag = (name: string, k: string) => {
      if (isTrue(s[k])) options.push(name);
      if (isTrue(s[k])) config[k] = true;
    };
    const one = (name: string, k: string) => {
      add(name, s[k]);
      if (s[k] !== undefined && s[k] !== null) config[k] = s[k];
    };

    let env: Record<string, string | null> = {};
    for (const f of Array.isArray(s.env_file) ? s.env_file : list(s.env_file)) {
      const path = at(String(isMap(f) ? f.path : f));
      if (session.vfs.exists(path)) env = { ...env, ...readEnvFile(reader.text(path), vars) };
      else if (!isMap(f) || f.required !== false) fail(`env file ${path} not found: stat ${path}: no such file or directory`);
    }
    for (const [k, v] of Object.entries(mapOf(s.environment))) env[k] = v ?? vars[k] ?? null;
    for (const [k, v] of Object.entries(env)) if (v !== null) options.push("-e", `${k}=${v}`);
    if (Object.keys(env).length > 0) config.environment = sorted(env);

    const volumes = ((s.volumes ?? []) as Yaml[]).map((v): Map => {
      if (isMap(v)) return v.type === "bind" || (typeof v.source === "string" && RELATIVE.test(v.source)) ? { ...v, source: at(String(v.source)) } : v;
      const [source, target, mode] = String(v).split(":");
      const more: Map = mode?.split(",").includes("ro") ? { read_only: true } : {};
      if (target === undefined) return { type: "volume", target: source, volume: {} };
      return /^[./~]/.test(source) ? { type: "bind", source: at(source), target, ...more, bind: { create_host_path: true } } : { type: "volume", source, target, ...more, volume: {} };
    });
    for (const v of volumes) {
      const mode = isTrue(v.read_only) ? ":ro" : "";
      if (v.type === "tmpfs") options.push("--tmpfs", String(v.target));
      else if (v.type === "bind") {
        // The long form does not make the folder for you.
        if (isMap(v.bind) && v.bind.create_host_path) options.push("-v", `${v.source}:${v.target}${mode}`);
        else options.push("--mount", `type=bind,source=${v.source},target=${v.target}${mode && ",readonly"}`);
      } else if (v.source === undefined) options.push("-v", String(v.target));
      else {
        const source = String(v.source);
        if (!(source in declared("volumes"))) invalid(`service "${key}" refers to undefined volume ${source}`);
        used.volumes.add(source);
        options.push("-v", `${real("volumes", source)}:${v.target}${mode}`);
      }
    }
    if (volumes.length > 0) config.volumes = volumes;

    const contents: FileFor[] = [];
    for (const kind of ["secrets", "configs"] as const) {
      const wanted = ((s[kind] ?? []) as Yaml[]).map((x): Map => (isMap(x) ? x : { source: x }));
      for (const x of wanted) {
        const source = String(x.source);
        const found = material(kind, source, key);
        const target = x.target === undefined ? (kind === "secrets" ? `/run/secrets/${source}` : `/${source}`) : String(x.target).startsWith("/") ? String(x.target) : `${kind === "secrets" ? "/run/secrets" : ""}/${x.target}`;
        if ("path" in found) options.push("--mount", `type=bind,source=${found.path},target=${target},readonly`);
        else contents.push({ target, content: found.content });
      }
      if (wanted.length > 0) config[kind] = wanted;
    }

    one("--restart", "restart");
    one("-h", "hostname");
    one("-w", "working_dir");
    one("-u", "user");
    one("--stop-signal", "stop_signal");
    one("--platform", "platform");
    one("--ipc", "ipc");
    one("--shm-size", "shm_size");
    one("--pids-limit", "pids_limit");
    one("-m", "mem_limit");
    one("--memory-reservation", "mem_reservation");
    one("--memory-swap", "memswap_limit");
    one("--cpus", "cpus");
    one("--cpu-shares", "cpu_shares");
    one("--cpuset-cpus", "cpuset");
    each("--cap-add", "cap_add");
    each("--cap-drop", "cap_drop");
    each("--security-opt", "security_opt");
    each("--tmpfs", "tmpfs");
    each("--dns", "dns");
    each("--dns-search", "dns_search");
    each("--group-add", "group_add");
    each("--device", "devices");
    each("--expose", "expose");
    each("--sysctl", "sysctls");
    each("--add-host", "extra_hosts", (h) => h.replace("=", ":"));
    flag("--privileged", "privileged");
    flag("--read-only", "read_only");
    flag("--init", "init");
    flag("-i", "stdin_open");
    flag("-t", "tty");
    const grace = seconds(s.stop_grace_period);
    if (grace !== undefined) options.push("--stop-timeout", String(Math.round(grace)));
    if (grace !== undefined) config.stop_grace_period = String(s.stop_grace_period);
    if (isMap(s.ulimits)) for (const [k, v] of Object.entries(s.ulimits)) options.push("--ulimit", `${k}=${isMap(v) ? `${v.soft}:${v.hard}` : v}`);
    if (isMap(s.logging)) {
      add("--log-driver", s.logging.driver);
      for (const [k, v] of Object.entries(isMap(s.logging.options) ? s.logging.options : {})) options.push("--log-opt", `${k}=${v}`);
      config.logging = s.logging;
    }
    for (const l of pairs(s.labels)) options.push("-l", l);
    if (s.labels) config.labels = mapOf(s.labels);
    const deploy = isMap(s.deploy) ? s.deploy : {};
    const limits = isMap(deploy.resources) && isMap(deploy.resources.limits) ? deploy.resources.limits : {};
    const reserved = isMap(deploy.resources) && isMap(deploy.resources.reservations) ? deploy.resources.reservations : {};
    add("-m", limits.memory);
    add("--cpus", limits.cpus);
    add("--pids-limit", limits.pids);
    add("--memory-reservation", reserved.memory);
    if (s.deploy) config.deploy = s.deploy;

    const entrypoint = s.entrypoint === undefined || s.entrypoint === null ? undefined : argv(s.entrypoint);
    if (entrypoint) options.push("--entrypoint", entrypoint[0] ?? "");
    const command = s.command === undefined || s.command === null ? undefined : argv(s.command);
    config.command = command ?? null;
    config.entrypoint = entrypoint ?? null;

    const ports = ((s.ports ?? []) as Yaml[]).map((p) => longPort(key, p));
    if (ports.length > 0) config.ports = ports;

    let networks: Service["networks"];
    if (typeof s.network_mode === "string") {
      if (/^(service|container):/.test(s.network_mode)) notSimulated(`network_mode: ${s.network_mode}`);
      networks = [{ name: s.network_mode, aliases: [] }];
      config.network_mode = s.network_mode;
    } else {
      const wanted = isMap(s.networks) ? Object.entries(s.networks) : list(s.networks).map((n): [string, Yaml] => [n, null]);
      const all = wanted.length > 0 ? wanted : [["default", null] as [string, Yaml]];
      networks = all.map(([n, mine]) => {
        if (n !== "default" && !(n in declared("networks"))) invalid(`service "${key}" refers to undefined network ${n}`);
        used.networks.add(n);
        const ip = isMap(mine) && mine.ipv4_address ? String(mine.ipv4_address) : undefined;
        return { name: real("networks", n), aliases: [key, ...(isMap(mine) ? list(mine.aliases) : [])], ip, ...(ip && { fixed: true }) };
      });
      config.networks = Object.fromEntries(all);
    }

    const depends: Record<string, string> = {};
    for (const [d, how] of isMap(s.depends_on) ? Object.entries(s.depends_on) : list(s.depends_on).map((d): [string, Yaml] => [d, null])) {
      const condition = isMap(how) ? String(how.condition ?? "service_started") : "service_started";
      if (!["service_started", "service_healthy", "service_completed_successfully"].includes(condition)) wrong(`${where}.depends_on.${d}.condition must be one of the following: "service_started", "service_healthy", "service_completed_successfully"`);
      if (d in services || !isMap(how) || how.required !== false) depends[d] = condition;
    }
    for (const l of list(s.links)) depends[l.split(":")[0]] ??= "service_started";
    for (const l of list(s.links)) if (l.includes(":")) options.push("--link", `${name}-${l.split(":")[0]}-1:${l.split(":")[1]}`);
    for (const d of Object.keys(depends)) if (!(d in services)) invalid(`service "${key}" depends on undefined service "${d}"`);
    if (Object.keys(depends).length > 0) config.depends_on = Object.fromEntries(Object.entries(depends).map(([d, condition]) => [d, { condition, required: true }]));

    let healthcheck: HealthOptions | undefined;
    if (isMap(s.healthcheck)) {
      const h = s.healthcheck;
      const test = typeof h.test === "string" ? ["CMD-SHELL", h.test] : list(h.test);
      if (test.length > 0 && !["CMD", "CMD-SHELL", "NONE"].includes(test[0])) fail(`${where}.healthcheck.test: when \`test\` is a list the first item must be either NONE, CMD or CMD-SHELL`);
      healthcheck = isTrue(h.disable) ? { test: ["NONE"] } : { test: test.length > 0 ? test : undefined, interval: seconds(h.interval), timeout: seconds(h.timeout), retries: h.retries === undefined ? undefined : Number(h.retries), startPeriod: seconds(h.start_period), startInterval: seconds(h.start_interval) };
      config.healthcheck = { ...h, ...(test.length > 0 && { test }) };
    }

    const b = s.build;
    const build: Service["build"] = b === undefined || b === null ? undefined : isMap(b)
      ? { context: at(String(b.context ?? ".")), dockerfile: b.dockerfile ? String(b.dockerfile) : undefined, inline: b.dockerfile_inline ? String(b.dockerfile_inline) : undefined, target: b.target ? String(b.target) : undefined, args: pairs(b.args), labels: pairs(b.labels), secrets: list(b.secrets).map((x) => {
          const found = material("secrets", x, key);
          return "path" in found ? `id=${x},src=${found.path}` : `id=${x},env=${own("secrets", x).environment}`;
        }) }
      : { context: at(String(b)), args: [], labels: [], secrets: [] };
    if (build) config.build = { context: build.context, dockerfile: build.dockerfile ?? "Dockerfile", ...(build.target && { target: build.target }), ...(build.args.length > 0 && { args: mapOf(build.args) }) };
    if (typeof s.image === "string") config.image = s.image;
    if (s.container_name) config.container_name = s.container_name;
    if (s.pull_policy) config.pull_policy = s.pull_policy;
    if (s.profiles) config.profiles = s.profiles;
    if (s.scale !== undefined) config.scale = Number(s.scale);
    const scale = Number(s.scale ?? deploy.replicas ?? 1);
    if (!Number.isInteger(scale) || scale < 0) wrong(`${where}.scale must be a integer`);

    return {
      config: sorted(config),
      service: {
        name: key,
        image: typeof s.image === "string" ? s.image : `${name}-${key}`,
        build,
        options,
        ports: ports.map((p) => `${p.host_ip ? `${p.host_ip}:` : ""}${p.published ? `${p.published}:` : ""}${p.target}${p.protocol === "tcp" ? "" : `/${p.protocol}`}`),
        command: [...(entrypoint?.slice(1) ?? []), ...(command ?? [])],
        networks,
        depends,
        scale,
        containerName: s.container_name === undefined || s.container_name === null ? undefined : String(s.container_name),
        healthcheck,
        files: contents,
        profiles: list(s.profiles),
        pull: s.pull_policy ? String(s.pull_policy) : undefined,
        tty: isTrue(s.tty),
      },
    };
  };

  const all = Object.entries(services).map(([key, s]) => readService(key, isMap(s) ? s : wrong(`services.${key} must be a mapping`)));
  // A service with a profile stays out unless someone asks for it.
  const profiles = o.profiles.length > 0 ? o.profiles : (vars.COMPOSE_PROFILES ?? "").split(",").filter(Boolean);
  const isActive = (s: Service) => s.profiles.length === 0 || profiles.includes("*") || s.profiles.some((p) => profiles.includes(p));
  const active = all.filter((x) => isActive(x.service));
  const chosen = active.map((x) => x.service);
  const disabled = all.map((x) => x.service).filter((s) => !isActive(s));
  for (const s of chosen) for (const d of Object.keys(s.depends)) {
    const off = disabled.find((x) => x.name === d);
    if (off) fail(`service "${d}" is required by "${s.name}" but is disabled. Can be enabled by profiles [${off.profiles.join(" ")}]`);
  }

  const labelsOf = (kind: Kind, key: string) => [...pairs(own(kind, key).labels), `com.docker.compose.project=${name}`, `com.docker.compose.${kind.slice(0, -1)}=${key}`];
  const resource = (kind: "networks" | "volumes", key: string): Resource => {
    const x = own(kind, key);
    return { key, name: real(kind, key), external: isTrue(x.external) || isMap(x.external), labels: labelsOf(kind, key), driver: x.driver ? String(x.driver) : undefined };
  };
  const shown = (kind: "networks" | "volumes") => Object.fromEntries([...used[kind]].map((k) => [k, { name: real(kind, k), ...own(kind, k) }]));
  const onlyUsed = (kind: "secrets" | "configs") => Object.fromEntries([...used[kind]].map((k) => [k, { name: `${name}_${k}`, ...own(kind, k), ...(own(kind, k).file !== undefined && { file: at(String(own(kind, k).file)) }) }]));
  const parts: Map = { networks: shown("networks"), volumes: shown("volumes"), secrets: onlyUsed("secrets"), configs: onlyUsed("configs") };
  return {
    name,
    dir,
    file,
    services: inOrder(chosen),
    disabled,
    networks: [...used.networks].map((key) => {
      const x = own("networks", key);
      const ipam = isMap(x.ipam) && Array.isArray(x.ipam.config) ? x.ipam.config[0] : undefined;
      return { ...resource("networks", key), internal: isTrue(x.internal), attachable: isTrue(x.attachable), subnet: isMap(ipam) && ipam.subnet ? String(ipam.subnet) : undefined, gateway: isMap(ipam) && ipam.gateway ? String(ipam.gateway) : undefined };
    }),
    volumes: [...used.volumes].map((key) => ({ ...resource("volumes", key), options: pairs(own("volumes", key).driver_opts) })),
    warnings,
    model: { name, services: sorted(Object.fromEntries(active.map((x) => [x.service.name, x.config]))), ...Object.fromEntries(Object.entries(parts).filter(([, v]) => Object.keys(v as Map).length > 0)) },
    vars,
  };
};

/** Each service after the ones it needs. */
export const inOrder = (services: Service[]): Service[] => {
  const done: Service[] = [];
  const visit = (s: Service, path: string[]) => {
    if (done.includes(s)) return;
    if (path.includes(s.name)) fail(`dependency cycle detected: ${[...path, s.name].join(" -> ")}: invalid compose project`);
    for (const d of Object.keys(s.depends)) {
      const other = services.find((x) => x.name === d);
      if (other) visit(other, [...path, s.name]);
    }
    done.push(s);
  };
  services.forEach((s) => visit(s, []));
  return done;
};

/** Changes when the container would be another one. */
export const fingerprint = (s: Service, imageId: string) => stableId(JSON.stringify([s.options, s.ports, s.command, s.networks, s.containerName, s.healthcheck, s.files, imageId]));
