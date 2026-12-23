/** compose.yaml: finding it, reading it, and what each service means for `docker create`. */
import type { ShellSession } from "@/lib/ShellSession";
import { isMap, parseYaml, Yaml, YamlError } from "@/lib/yaml";
import { words } from "./dockerfile";
import { fail, stableId } from "./util";

type Map = { [key: string]: Yaml };

export interface Service {
  name: string;
  image: string;
  build?: { context: string; dockerfile?: string; target?: string; args: string[] };
  /** Options for `docker create`, without the name and the ports. */
  options: string[];
  ports: string[];
  command: string[];
  networks: { name: string; aliases: string[]; ip?: string }[];
  /** Service -> what has to be true before this one starts. */
  depends: Record<string, string>;
  scale: number;
  containerName?: string;
  health?: { test: string[]; interval: number; retries: number; startPeriod: number };
  tty: boolean;
}

interface Resource {
  name: string;
  external: boolean;
}

export interface Project {
  name: string;
  dir: string;
  file: string;
  services: Service[];
  networks: (Resource & { driver?: string; internal: boolean; subnet?: string })[];
  volumes: Resource[];
  warnings: string[];
  /** The file with its variables replaced, for `compose config`. */
  model: Map;
}

export interface ComposeOptions {
  files: string[];
  project?: string;
  profiles: string[];
  envFile?: string;
  dir?: string;
}

const FILES = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"];

const SERVICE_KEYS = new Set(
  ("annotations attach blkio_config build cap_add cap_drop cgroup command configs container_name cpu_count cpus credential_spec depends_on deploy develop device_cgroup_rules devices dns dns_opt dns_search " +
    "domainname entrypoint env_file environment expose extends external_links extra_hosts group_add healthcheck hostname image init ipc isolation labels links logging mac_address mem_limit mem_reservation " +
    "mem_swappiness memswap_limit network_mode networks oom_kill_disable oom_score_adj pid pids_limit platform ports privileged profiles pull_policy read_only restart runtime scale secrets security_opt " +
    "shm_size stdin_open stop_grace_period stop_signal storage_opt sysctls tmpfs tty ulimits user userns_mode uts volumes volumes_from working_dir").split(" ")
);
const TOP_KEYS = new Set(["name", "version", "services", "networks", "volumes", "configs", "secrets", "include"]);

const invalid = (why: string): never => fail(`${why}: invalid compose project`);

/** A list that may also be written as a map: environment, labels, args. */
const pairs = (value: Yaml | undefined): string[] => {
  if (isMap(value)) return Object.entries(value).map(([k, v]) => (v === null ? k : `${k}=${v}`));
  return list(value);
};
const list = (value: Yaml | undefined): string[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value.map(String) : [String(value)]);

/** command: a list of words, or a line that is split like the shell does, but not run by it. */
const argv = (value: Yaml | undefined): string[] => (typeof value === "string" ? words(value) : list(value));

const seconds = (value: Yaml | undefined, byDefault: number): number => {
  if (value === undefined || value === null) return byDefault;
  const unit = { ms: 0.001, s: 1, m: 60, h: 3600 };
  const parts = [...String(value).matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)];
  return parts.length > 0 ? parts.reduce((n, [, x, u]) => n + Number(x) * unit[u as keyof typeof unit], 0) : byDefault;
};

/** $NAME, ${NAME}, ${NAME:-default}, ${NAME:?message} and $$, everywhere in the file. */
const interpolate = (value: Yaml, vars: Record<string, string | undefined>, warn: (name: string) => void): Yaml => {
  if (Array.isArray(value)) return value.map((v) => interpolate(v, vars, warn));
  if (isMap(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, vars, warn)]));
  if (typeof value !== "string") return value;
  return value.replace(/\$\$|\$\{(\w+)(?:(:?[-?+])([^}]*))?\}|\$(\w+)/g, (whole, braced?: string, op?: string, word = "", bare?: string) => {
    if (whole === "$$") return "$";
    const name = braced ?? bare!;
    const found = vars[name];
    const missing = found === undefined || (op?.startsWith(":") && found === "");
    if (op?.endsWith("-")) return missing ? word : found!;
    if (op?.endsWith("+")) return missing ? "" : word;
    if (op?.endsWith("?")) return missing ? fail(`error while interpolating: required variable ${name} is missing a value${word ? `: ${word}` : ""}`) : found!;
    if (found === undefined) warn(name);
    return found ?? "";
  });
};

/** A second file goes on top of the first: maps join, lists of ports and volumes add up, the rest is replaced. */
const merge = (base: Yaml, over: Yaml, key = ""): Yaml => {
  if (isMap(base) && isMap(over)) return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(over)])].map((k) => [k, k in base && k in over ? merge(base[k], over[k], k) : k in over ? over[k] : base[k]]));
  if (["environment", "labels"].includes(key)) return [...pairs(base), ...pairs(over)];
  if (Array.isArray(base) && Array.isArray(over) && ["ports", "volumes", "expose", "env_file", "dns"].includes(key)) return [...base, ...over];
  return over;
};

const envFile = (text: string): Record<string, string> =>
  Object.fromEntries(
    text.split("\n").map((l) => l.trim().replace(/^export\s+/, "")).filter((l) => /^\w+=/.test(l)).map((l) => {
      const value = l.slice(l.indexOf("=") + 1).trim();
      return [l.slice(0, l.indexOf("=")), /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value.replace(/\s+#.*$/, "")];
    })
  );

const parent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

const findFiles = (session: ShellSession, o: ComposeOptions): string[] => {
  if (o.files.length > 0) {
    return o.files.map((f) => {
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

export const loadProject = (session: ShellSession, o: ComposeOptions): Project => {
  const files = findFiles(session, o);
  const dir = o.dir ?? parent(files[0]);
  const at = (path: string) => (path.startsWith("/") ? path : session.resolvePath(path.startsWith("~") ? path : `${dir}/${path}`));
  const read = (path: string): string => {
    const text = session.readForRedirect(path);
    return "error" in text ? fail(`open ${path}: ${text.error.toLowerCase()}`) : text.content;
  };

  const warnings: string[] = [];
  const dotenv = o.envFile ? at(o.envFile) : `${dir}/.env`;
  if (o.envFile && !session.vfs.exists(dotenv)) fail(`couldn't find env file: ${dotenv}`);
  const vars: Record<string, string | undefined> = { ...(session.vfs.exists(dotenv) ? envFile(read(dotenv)) : {}), ...session.envVars };
  const blank = new Set<string>();

  let model: Yaml = {};
  for (const f of files) {
    let one: Yaml;
    try {
      one = parseYaml(read(f));
    } catch (e) {
      if (e instanceof YamlError) return fail(e.message);
      throw e;
    }
    if (one === null) fail("empty compose file");
    if (!isMap(one)) return fail(`top-level object must be a mapping`);
    if ("version" in one) warnings.push(`${f}: \`version\` is obsolete`);
    model = merge(model, interpolate(one, vars, (name) => blank.add(name)));
  }
  for (const name of blank) warnings.unshift(`The "${name}" variable is not set. Defaulting to a blank string.`);

  const file = files[0];
  const top = model as Map;
  const wrong = (why: string) => fail(`validating ${file}: ${why}`);
  for (const key of Object.keys(top)) if (!TOP_KEYS.has(key) && !key.startsWith("x-")) wrong(`(root) additional properties '${key}' not allowed`);
  if (top.services !== undefined && !isMap(top.services)) wrong("services must be a mapping");
  const services = (top.services ?? {}) as Map;
  if (Object.keys(services).length === 0) fail("no service selected");
  const name = projectName(String(o.project ?? vars.COMPOSE_PROJECT_NAME ?? top.name ?? dir.split("/").pop() ?? "")) || fail("project name must not be empty");
  delete top.version;

  const declared = (kind: "networks" | "volumes"): Map => (isMap(top[kind]) ? (top[kind] as Map) : {});
  const real = (kind: "networks" | "volumes", key: string): string => {
    const own = declared(kind)[key];
    if (isMap(own) && typeof own.name === "string") return own.name;
    return isMap(own) && own.external ? key : `${name}_${key}`;
  };
  const usedNetworks = new Set<string>();
  const usedVolumes = new Set<string>();

  const readService = (key: string, s: Map): Service => {
    const where = `services.${key}`;
    for (const k of Object.keys(s)) if (!SERVICE_KEYS.has(k) && !k.startsWith("x-")) wrong(`${where} additional properties '${k}' not allowed`);
    if (s.image === undefined && s.build === undefined) invalid(`service "${key}" has neither an image nor a build context specified`);
    for (const k of ["ports", "volumes"]) if (s[k] !== undefined && s[k] !== null && !Array.isArray(s[k])) wrong(`${where}.${k} must be a array`);
    for (const k of ["image", "container_name", "restart", "hostname", "working_dir"]) if (s[k] !== undefined && typeof s[k] !== "string") wrong(`${where}.${k} must be a string`);
    if (typeof s.image === "string" && /[:@]$|\s|^$/.test(s.image)) fail(`unable to get image '${s.image}': Error response from daemon: invalid reference format`);
    if (s.extends || s.volumes_from) fail(`service "${key}": ${s.extends ? "extends" : "volumes_from"} is not part of this playground`);

    const options: string[] = [];
    const add = (flag: string, value: Yaml | undefined) => value !== undefined && value !== null && options.push(flag, String(value));
    for (const f of Array.isArray(s.env_file) ? s.env_file : list(s.env_file)) {
      const path = at(String(isMap(f) ? f.path : f));
      if (session.vfs.exists(path)) options.push("--env-file", path);
      else if (!isMap(f) || f.required !== false) fail(`env file ${path} not found: stat ${path}: no such file or directory`);
    }
    for (const e of pairs(s.environment)) options.push("-e", e.includes("=") || vars[e] === undefined ? e : `${e}=${vars[e]}`);
    for (const v of (s.volumes ?? []) as Yaml[]) {
      const [source, target, mode] = isMap(v) ? [v.source, v.target, v.read_only ? "ro" : undefined].map((x) => (x === undefined || x === null ? undefined : String(x))) : String(v).split(":");
      if (isMap(v) && v.type === "tmpfs") continue;
      if (target === undefined) options.push("-v", String(isMap(v) ? v.target : source));
      else if (source === undefined) options.push("-v", target);
      else if (/^[./~]/.test(source)) options.push("-v", [at(source), target, mode].filter(Boolean).join(":"));
      else {
        if (!(source in declared("volumes"))) invalid(`service "${key}" refers to undefined volume ${source}`);
        usedVolumes.add(source);
        options.push("-v", [real("volumes", source), target, mode].filter(Boolean).join(":"));
      }
    }
    add("--restart", s.restart);
    add("-h", s.hostname);
    add("-w", s.working_dir);
    add("-u", s.user);
    for (const l of pairs(s.labels)) options.push("-l", l);
    if (s.stdin_open === true) options.push("-i");
    if (s.tty === true) options.push("-t");
    const entrypoint = s.entrypoint === undefined || s.entrypoint === null ? undefined : argv(s.entrypoint);
    if (entrypoint) options.push("--entrypoint", entrypoint[0] ?? "");

    const ports = ((s.ports ?? []) as Yaml[]).map((p) => {
      if (!isMap(p)) {
        if (!/^([\d.]+:)?(\d*:)?\d+(\/(tcp|udp))?$/.test(String(p))) fail(`services.${key}.ports: invalid containerPort: ${p}`);
        return String(p).replace(/^:/, "");
      }
      return p.published === undefined ? String(p.target) : `${p.published}:${p.target}`;
    });

    let networks: Service["networks"];
    if (typeof s.network_mode === "string") networks = [{ name: s.network_mode, aliases: [] }];
    else {
      const wanted = isMap(s.networks) ? Object.entries(s.networks) : list(s.networks).map((n): [string, Yaml] => [n, null]);
      networks = (wanted.length > 0 ? wanted : [["default", null] as [string, Yaml]]).map(([n, own]) => {
        if (n !== "default" && !(n in declared("networks"))) invalid(`service "${key}" refers to undefined network ${n}`);
        usedNetworks.add(n);
        return { name: real("networks", n), aliases: [key, ...(isMap(own) ? list(own.aliases) : [])], ip: isMap(own) && own.ipv4_address ? String(own.ipv4_address) : undefined };
      });
    }

    const depends: Record<string, string> = isMap(s.depends_on)
      ? Object.fromEntries(Object.entries(s.depends_on).map(([d, how]) => [d, isMap(how) ? String(how.condition ?? "service_started") : "service_started"]))
      : Object.fromEntries(list(s.depends_on).map((d) => [d, "service_started"]));
    for (const l of list(s.links)) depends[l.split(":")[0]] ??= "service_started";
    for (const d of Object.keys(depends)) if (!(d in services)) invalid(`service "${key}" depends on undefined service "${d}"`);

    const h = isMap(s.healthcheck) && !s.healthcheck.disable ? s.healthcheck : undefined;
    const test = typeof h?.test === "string" ? ["CMD-SHELL", h.test] : list(h?.test);
    const deploy = isMap(s.deploy) ? s.deploy : {};
    const b = s.build;
    return {
      name: key,
      image: typeof s.image === "string" ? s.image : `${name}-${key}`,
      build: b === undefined || b === null ? undefined : isMap(b)
        ? { context: at(String(b.context ?? ".")), dockerfile: b.dockerfile ? String(b.dockerfile) : undefined, target: b.target ? String(b.target) : undefined, args: pairs(b.args) }
        : { context: at(String(b)), args: [] },
      options,
      ports,
      command: [...(entrypoint?.slice(1) ?? []), ...argv(s.command)],
      networks,
      depends,
      scale: Number(s.scale ?? deploy.replicas ?? 1),
      containerName: s.container_name === undefined ? undefined : String(s.container_name),
      health: h && test.length > 0 && test[0] !== "NONE"
        ? { test: test[0] === "CMD-SHELL" ? ["/bin/sh", "-c", test[1] ?? ""] : test[0] === "CMD" ? test.slice(1) : test, interval: seconds(h.interval, 30), retries: Number(h.retries ?? 3), startPeriod: seconds(h.start_period, 0) }
        : undefined,
      tty: s.tty === true,
    };
  };

  // A service with a profile stays out unless someone asks for it.
  const inProfile = (s: Yaml) => !isMap(s) || !s.profiles || o.profiles.includes("*") || list(s.profiles).some((p) => o.profiles.includes(p));
  const all = Object.entries(services).map(([key, s]) => {
    if (!isMap(s)) return wrong(`services.${key} must be a mapping`);
    return { active: inProfile(s), service: readService(key, s) };
  });
  const active = all.filter((x) => x.active).map((x) => x.service);
  return {
    name,
    dir,
    file,
    services: inOrder(active),
    networks: [...usedNetworks].map((n) => {
      const own = declared("networks")[n];
      const config = isMap(own) && isMap(own.ipam) && Array.isArray(own.ipam.config) ? own.ipam.config[0] : undefined;
      return { name: real("networks", n), external: isMap(own) && !!own.external, driver: isMap(own) && own.driver ? String(own.driver) : undefined, internal: isMap(own) && own.internal === true, subnet: isMap(config) && config.subnet ? String(config.subnet) : undefined };
    }),
    volumes: [...usedVolumes].map((v) => ({ name: real("volumes", v), external: isMap(declared("volumes")[v]) && !!(declared("volumes")[v] as Map).external })),
    warnings,
    model: { name, ...top },
  };
};

/** Each service after the ones it needs. */
const inOrder = (services: Service[]): Service[] => {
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
export const fingerprint = (s: Service, imageId: string) => stableId(JSON.stringify([s.options, s.ports, s.command, s.networks, s.containerName, imageId]));
