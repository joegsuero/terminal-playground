/**
 * Shared plumbing for the simulated Docker CLI: the handler contract, errors,
 * option parsing, image references, lookups and table rendering.
 */
import type { DockerEngine } from "@/lib/DockerEngine";
import { rawText } from "@/lib/process";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { DockerContainer, DockerImage, NetworkAttachment } from "@/types/types";
import { parseSize } from "@/lib/imageArchive";
import { describe, GROUPS, optionsOf } from "./usage";

export { parseSize };

// ---- Handler contract -------------------------------------------------------

export interface DockerOutput {
  out?: string;
  /** Exact text (a tar archive), with no line break added. */
  raw?: string;
  /** Printed as an error line, after `out`. */
  err?: string;
  /** A dimmed aside from the simulator (what real Docker would do differently). */
  note?: string;
  /** Exit status, when it is not 1 after an error and 0 otherwise. */
  code?: number;
}

/** The shell `docker` was typed in, for its files and its input. */
export interface Client {
  session: ShellSession;
  io: ProcessIO;
}

/**
 * `args` are the words after the subcommand: for `docker run -d nginx`, ["-d", "nginx"].
 * Commands that take their time are generators, and return the exit status.
 */
export type DockerCommandFunction = (args: string[], engine: DockerEngine, client: Client) => DockerOutput | string | Running;

/** Thrown by handlers; the session prints the message as an error line, and the aside after it. */
export class DockerError extends Error {
  constructor(
    message: string,
    readonly note?: string,
    /** Exit status, when it is not the usual one of the command. */
    readonly code?: number
  ) {
    super(message);
  }
}

export const fail = (message: string, note?: string, code?: number): never => {
  throw new DockerError(message, note, code);
};

/** For what the real Docker does and this playground does not. */
export const notSimulated = (what: string): never => fail("", `(${what} is part of the real Docker, but this playground does not simulate it: nothing was done)`);

/** Dispatch a management command: `docker volume SUB`, `docker container SUB`… */
export const group =
  (name: string, cmds: Record<string, DockerCommandFunction>, aliases: Record<string, string> = {}): DockerCommandFunction =>
  (args, engine, client) => {
    const [sub, ...rest] = args;
    if (!sub || sub === "--help" || sub === "help") {
      const width = Math.max(...Object.keys(cmds).map((c) => c.length));
      return (
        `Usage:  docker ${name} COMMAND\n\n${GROUPS[name] ?? `Manage ${name}s`}\n\nCommands:\n` +
        Object.keys(cmds).sort().map((c) => `  ${c.padEnd(width)}   ${describe(`${name} ${c}`)}`.trimEnd()).join("\n") +
        `\n\nRun 'docker ${name} COMMAND --help' for more information on a command.`
      );
    }
    const fn = cmds[Object.hasOwn(aliases, sub) ? aliases[sub] : sub] ?? fail(`docker: '${name} ${sub}' is not a docker command.\nSee 'docker ${name} --help'`);
    return fn(rest, engine, client);
  };

// ---- Option parsing ---------------------------------------------------------

export interface OptionSpec {
  /** Flags without a value, e.g. ["-d", "--detach", "-a"]. Single letters combine: -it, -aq. */
  bool?: string[];
  /** Flags that take a value, e.g. ["--name", "-p"]. */
  value?: string[];
  /** Real options that are not simulated. */
  missing?: string[];
  /** Stop at the first positional (run, exec: the rest is the container command). */
  stopAtPositional?: boolean;
}

export interface ParsedOptions {
  has: (...names: string[]) => boolean;
  /** Whether it was turned off: --name=false. */
  off: (name: string) => boolean;
  /** Every value given for any of the names, in order. */
  all: (...names: string[]) => string[];
  /** The last value given for any of the names. */
  get: (...names: string[]) => string | undefined;
  positional: string[];
}

export const parseOptions = (cmd: string, args: string[], spec: OptionSpec): ParsedOptions => {
  const bool = new Set(spec.bool ?? []);
  const value = new Set(spec.value ?? []);
  const seen: [string, string | true][] = [];
  /** Given as --name=false: for the few that are on unless told otherwise. */
  const off: string[] = [];
  const positional: string[] = [];
  /** The client does not get to ask the daemon anything: another status. */
  const wrong = (message: string) => fail(`${message}\nSee '${`docker ${cmd}`.trim()} --help'.`, undefined, 125);
  const check = (name: string) => void (spec.missing?.includes(name) && notSimulated(`the option ${name} of docker ${cmd}`));

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (positional.length > 0 && spec.stopAtPositional) {
      positional.push(a);
      continue;
    }
    if (a === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq === -1 ? a : a.slice(0, eq);
      check(name);
      if (value.has(name)) {
        const v = eq === -1 ? args[++i] : a.slice(eq + 1);
        if (v === undefined) wrong(`flag needs an argument: ${name}`);
        seen.push([name, v]);
      } else if (bool.has(name)) {
        const given = eq === -1 ? "true" : a.slice(eq + 1);
        if (!/^(1|0|t|f|true|false)$/i.test(given)) wrong(`invalid argument "${given}" for "${name}" flag: strconv.ParseBool: parsing "${given}": invalid syntax`);
        if (/^(1|t)/i.test(given)) seen.push([name, true]);
        else off.push(name);
      } else {
        wrong(`unknown flag: ${name}`);
      }
    } else if (a.startsWith("-") && a.length > 1) {
      // -p 8080:80, -p8080:80, -it, -aq, -dit
      for (let j = 1; j < a.length; j++) {
        const name = `-${a[j]}`;
        if (value.has(name)) {
          const rest = a.slice(j + 1);
          const v = rest !== "" ? rest : args[++i];
          if (v === undefined) wrong(`flag needs an argument: '${a[j]}' in ${name}`);
          seen.push([name, v]);
          break;
        } else if (bool.has(name)) {
          seen.push([name, true]);
        } else {
          wrong(`unknown shorthand flag: '${a[j]}' in ${a}`);
        }
      }
    } else {
      positional.push(a);
    }
  }

  return {
    off: (name) => off.includes(name),
    has: (...names) => seen.some(([n]) => names.includes(n)),
    all: (...names) => seen.filter(([n, v]) => names.includes(n) && v !== true).map(([, v]) => v as string),
    get: (...names) => {
      const vals = seen.filter(([n, v]) => names.includes(n) && v !== true);
      return vals.length ? (vals[vals.length - 1][1] as string) : undefined;
    },
    positional,
  };
};

/** parseOptions with the options of the command's own help text. */
export const readOptions = (cmd: string, args: string[], stopAtPositional = false): ParsedOptions => parseOptions(cmd, args, { ...optionsOf(cmd), stopAtPositional });

// ---- References and lookups -------------------------------------------------

export interface ImageRef {
  repository: string;
  tag: string;
}

/** "nginx" -> nginx:latest, "node:16-alpine", "my-registry/nginx" -> latest. */
export const parseRef = (ref: string): ImageRef => {
  const slash = ref.lastIndexOf("/");
  const colon = ref.lastIndexOf(":");
  if (colon > slash) return { repository: ref.slice(0, colon), tag: ref.slice(colon + 1) || "latest" };
  return { repository: ref, tag: "latest" };
};

export const refString = (r: ImageRef) => `${r.repository}:${r.tag}`;

/** 12-character id as Docker shows it. */
export const shortId = (id: string) => id.replace(/^sha256:/, "").slice(0, 12);

const HEX = "0123456789abcdef";
export const newId = () => Array.from({ length: 64 }, () => HEX[Math.floor(Math.random() * 16)]).join("");
/** 64 hex characters that are always the same for the same seed. */
export const stableId = (seed: string) =>
  Array.from({ length: 64 }, (_, i) => HEX[Math.floor(noise(`${seed}#${i}`) * 16)]).join("");

/** When an image of the registry was made: some days ago, always the same for the same name. */
export const publishedAt = (repository: string, tag: string): string => new Date(Date.now() - (3 + Math.floor(noise(`${repository}:${tag}/age`) * 30)) * 86_400_000).toISOString();

/** bytes -> "187MB", the way Docker prints sizes. */
export const formatSize = (bytes: number): string => {
  const unit = ["B", "kB", "MB", "GB", "TB"];
  let i = 0;
  for (; bytes >= 1000 && i < unit.length - 1; i++) bytes /= 1000;
  return `${Number(bytes.toPrecision(3))}${unit[i]}`;
};

/** The first line of what a command does, as it ends its messages about arguments. */
const aboutOf = (cmd: string) => {
  const about = describe(cmd);
  return about && `\n\n${about}`;
};

/** Every arg must be present: `"docker stop" requires at least 1 argument.` */
export const requireArgs = (cmd: string, args: string[], min: number, usage: string, exact = false) => {
  if (args.length < min || (exact && args.length !== min)) {
    const what = exact ? `exactly ${min}` : `at least ${min}`;
    fail(
      `"docker ${cmd}" requires ${what} argument${min === 1 ? "" : "s"}.\n` +
        `See 'docker ${cmd} --help'.\n\nUsage:  ${usage}${aboutOf(cmd)}`,
      undefined,
      1
    );
  }
};

/** Prune and friends ask first, unless -f says yes. No answer means no. */
export function* confirm({ io }: Client, force: boolean, warning: string): Running<boolean> {
  return force || (yield* ask(io, `${warning}\nAre you sure you want to continue? [y/N] `));
}

/** A yes or no question, to the keyboard or to a pipe. */
export function* ask(io: ProcessIO, prompt: string): Running<boolean> {
  if (io.in) io.write([rawText(prompt)]);
  const answer = io.in ? io.in.line() : yield { ask: { prompt } };
  return /^\s*y(es)?\s*$/i.test(answer ?? "");
}

/** Something a prune may take away: when it was made, and its labels. */
export interface Prunable {
  created?: string;
  labels?: Record<string, string>;
}

/** What --filter leaves for a prune: until=TIME, label=KEY[=VALUE] and label!=... */
const pruneFilter = (filters: string[]): ((x: Prunable) => boolean) => {
  const tests = filters.map((f): ((x: Prunable) => boolean) => {
    const [key, value = ""] = f.split(/=(.*)/s);
    if (key === "until") {
      const limit = parseWhen(value) ?? fail(`Error response from daemon: failed to parse value as time or duration: "${value}"`);
      return (x) => (Date.parse(x.created ?? "") || 0) < limit;
    }
    if (key === "label") return (x) => hasLabel(x.labels, value);
    if (key === "label!") return (x) => !hasLabel(x.labels, value);
    return fail(`Error response from daemon: invalid filter '${key}'`);
  });
  return (x) => tests.every((t) => t(x));
};

/** "app" or "app=shop". */
export const hasLabel = (labels: Record<string, string> | undefined, wanted: string): boolean => {
  const [key, value] = wanted.split(/=(.*)/s);
  return !!labels && Object.hasOwn(labels, key) && (value === undefined || labels[key] === value);
};

/** A `prune` command: ask, remove, and say what is gone. */
export const pruneCommand = (
  name: string,
  warning: (o: ParsedOptions) => string,
  remove: (engine: DockerEngine, o: ParsedOptions, wanted: (x: Prunable) => boolean) => string
): DockerCommandFunction =>
  function* (args, engine, client) {
    const o = readOptions(name, args);
    const filters = o.all("--filter");
    const wanted = pruneFilter(filters);
    const text = name === "system prune" && filters.length > 0 ? `${warning(o).trimEnd()}\n\nItems to be pruned will be filtered with:\n${filters.map((f) => `- ${f}`).join("\n")}\n` : warning(o);
    if (!(yield* confirm(client, o.has("-f", "--force"), text))) return 0;
    const gone = remove(engine, o, wanted).trimEnd();
    if (gone) client.io.write([rawText(gone + "\n")]);
    return 0;
  };

const UNITS: Record<string, number> = { ns: 1e-6, us: 1e-3, µs: 1e-3, ms: 1, s: 1e3, m: 6e4, h: 3.6e6 };

/** "1m30s" -> milliseconds, or null when it is not a duration. */
export const parseDuration = (text: string): number | null => {
  if (text === "0") return 0;
  if (!/^(\d+(\.\d*)?(ns|us|µs|ms|s|m|h))+$/.test(text)) return null;
  return [...text.matchAll(/(\d+(?:\.\d*)?)(ns|us|µs|ms|s|m|h)/g)].reduce((n, [, x, unit]) => n + Number(x) * UNITS[unit], 0);
};

/** What --since and --until take: a date, seconds since 1970, or how long ago ("10m"). null when it is none of them. */
export const parseWhen = (text: string): number | null => {
  const ago = parseDuration(text);
  if (ago !== null && text !== "0") return Date.now() - ago;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text) * 1000;
  if (!/^\d{4}-\d\d-\d\d/.test(text)) return null;
  const at = Date.parse(/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(text) && text.split(":").length === 2 ? `${text}:00` : text);
  return Number.isNaN(at) ? null : at;
};

/** --since or --until, in milliseconds. */
export const timeOption = (o: ParsedOptions, name: "--since" | "--until"): number | undefined => {
  const text = o.get(name);
  return text === undefined ? undefined : parseWhen(text) ?? fail(`invalid value for "${name.slice(2)}": failed to parse value as time or duration: "${text}"`);
};

/** "512m", "1.5g", "1048576" -> bytes, or null. */
export const parseBytes = (text: string): number | null => {
  const m = text.trim().match(/^(\d+(?:\.\d+)?)\s*([kmgt]?)(i?b)?$/i);
  return m ? Math.floor(Number(m[1]) * 1024 ** " kmgt".indexOf(m[2].toLowerCase() || " ")) : null;
};

/** Bytes the way `docker stats` writes them: 7.5MiB. */
export const formatBinary = (bytes: number): string => {
  const unit = ["B", "KiB", "MiB", "GiB"];
  let i = 0;
  for (; bytes >= 1024 && i < unit.length - 1; i++) bytes /= 1024;
  return `${Number(bytes.toPrecision(4))}${unit[i]}`;
};

/** --filter key=value, as many times as given. A row stays when it meets them all. */
export const keep = <T>(rows: T[], filters: string[], tests: Record<string, (row: T, value: string) => boolean>): T[] => {
  for (const f of filters) {
    const [key, value = ""] = f.split(/=(.*)/s);
    if (!f.includes("=")) fail(`invalid argument "${f}" for "-f, --filter" flag: invalid filter '${f}'`);
    const test = Object.hasOwn(tests, key) ? tests[key] : fail(`Error response from daemon: invalid filter '${key}'`);
    // The same key twice means either of them.
    const values = filters.filter((x) => x.startsWith(`${key}=`)).map((x) => x.slice(key.length + 1));
    rows = rows.filter((r) => (values.length > 0 ? values : [value]).some((v) => test(r, v)));
  }
  return rows;
};

export const findContainer = (engine: DockerEngine, ref: string): DockerContainer | undefined =>
  engine.containers.find((c) => c.name === ref || c.name === ref.replace(/^\//, "")) ??
  (ref.length >= 3 && /^[0-9a-f]+$/.test(ref)
    ? engine.containers.find((c) => c.id.startsWith(ref))
    : undefined);

/** By repository[:tag] or by (short) image id. */
export const findImage = (engine: DockerEngine, ref: string): DockerImage | undefined => {
  const r = parseRef(ref);
  return (
    engine.images.find((i) => i.repository === r.repository && i.tag === r.tag) ??
    (/^(sha256:)?[0-9a-f]{3,}$/.test(ref)
      ? engine.images.find((i) => shortId(i.id).startsWith(shortId(ref)) || i.id === ref)
      : undefined)
  );
};

export const requireContainer = (engine: DockerEngine, ref: string) =>
  findContainer(engine, ref) ?? fail(`Error response from daemon: No such container: ${ref}`);

const ADJECTIVES = ["admiring", "bold", "brave", "clever", "eager", "focused", "gifted", "happy", "jolly", "keen", "loving", "nifty", "quirky", "relaxed", "serene", "vibrant", "wizardly", "zealous"];
const NAMES = ["babbage", "curie", "darwin", "einstein", "feynman", "hopper", "kepler", "lovelace", "noether", "pascal", "ritchie", "shannon", "tesla", "thompson", "torvalds", "turing", "wozniak"];

export const randomName = (engine: DockerEngine): string => {
  for (;;) {
    const n = `${ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)]}_${NAMES[Math.floor(Math.random() * NAMES.length)]}`;
    if (!engine.containers.some((c) => c.name === n)) return n;
  }
};

// ---- Rendering ----------------------------------------------------------------

/** Columns with three spaces after the longest value, and at least `narrowest` wide, as the Docker CLI writes them. */
export const table = (header: string[], rows: string[][], narrowest = 10): string => {
  const widths = header.map((h, i) => Math.max(narrowest, 3 + Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length))));
  const fmt = (r: string[]) => r.map((c, i) => (i === r.length - 1 ? c : (c ?? "").padEnd(widths[i]))).join("").trimEnd();
  return [fmt(header), ...rows.map(fmt)].join("\n");
};

/** "3 minutes", "About an hour", "2 days" from an ISO time; older labels pass through. */
export const humanSince = (iso: string | undefined, now = Date.now()): string | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 1) return "Less than a second";
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.round(s / 60);
  if (m === 1) return "About a minute";
  if (m < 60) return `${m} minutes`;
  const h = Math.round(m / 60);
  if (h === 1) return "About an hour";
  if (h < 48) return `${h} hours`;
  return `${Math.round(h / 24)} days`;
};

export const ago = (iso: string): string => {
  const since = humanSince(iso);
  return since ? `${since} ago` : iso;
};

/** Deterministic pseudo-random number in [0, 1) from a string. */
export const noise = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // Final avalanche (murmur3 fmix32): seeds that differ only at the end
  // ("x#1", "x#2") must still land far apart.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/** "8080:80" -> "0.0.0.0:8080->80/tcp". */
export const portString = (p: string, binding: { ip?: string; udp?: boolean } = {}) => {
  const [host, container] = p.includes(":") ? p.split(":") : [p, p];
  return `${binding.ip ?? "0.0.0.0"}:${host}->${container}/${binding.udp ? "udp" : "tcp"}`;
};

/** "80/tcp": the port of the container in one of its "8080:80". */
export const insidePort = (c: DockerContainer, p: string) => `${p.split(":")[1]}/${c.bindings?.[p]?.udp ? "udp" : "tcp"}`;

/** The PORTS column of `docker ps`: what is published, and what is only declared. */
export const portsText = (c: DockerContainer): string => {
  if (c.status !== "running") return "";
  const published = new Set(c.ports.map((p) => insidePort(c, p)));
  const number = (p: string) => parseInt(p, 10);
  const inside = (p: string) => number(p.split(":")[1] ?? p);
  return [
    ...(c.exposed ?? []).filter((e) => !published.has(e)).map((text) => ({ at: number(text), text })),
    ...c.ports.map((p) => ({ at: inside(p), text: portString(p, c.bindings?.[p]) })),
  ].sort((a, b) => a.at - b.at).map((x) => x.text).join(", ");
};

/** The networks a container is on. The first one gives it its way out. */
export const attachments = (c: DockerContainer): NetworkAttachment[] => c.networks ?? [{ name: c.network ?? "bridge" }];
export const isOn = (c: DockerContainer, network: string) => attachments(c).some((a) => a.name === network);

/** The start of the addresses of a network, "172.18", or null when it has none. */
export const subnetOf = (engine: DockerEngine, network: string): string | null => {
  const bridges = engine.networks.filter((n) => n.driver === "bridge");
  const i = bridges.findIndex((n) => n.name === network);
  return i === -1 ? null : bridges[i].subnet ?? `172.${17 + i}`;
};

/** 172.18, 172.19...: the first one no network uses. */
export const freeSubnet = (engine: DockerEngine): string => {
  const taken = new Set(engine.networks.map((n) => subnetOf(engine, n.name)));
  let n = 18;
  while (taken.has(`172.${n}`)) n++;
  return `172.${n}`;
};

/** The address of a running container on a network ("" when it has none). */
export const containerIp = (c: DockerContainer, network = attachments(c)[0]?.name): string =>
  (c.status === "running" && attachments(c).find((a) => a.name === network)?.ip) || "";

const toNumber = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
const toAddress = (n: number) => [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join(".");

export interface Range {
  /** "172.18.0.0/16" */
  cidr: string;
  gateway: string;
  bits: number;
  contains: (ip: string) => boolean;
  /** Its n-th address. */
  at: (n: number) => string;
}

/** "10.5.0.0/24", or null when it is not written like that. */
export const parseRange = (cidr: string, gateway?: string): Range | null => {
  const m = cidr.match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
  const bits = Number(m?.[2]);
  if (!m || bits > 32 || m[1].split(".").some((n) => Number(n) > 255)) return null;
  const size = 2 ** (32 - bits);
  const first = Math.floor(toNumber(m[1]) / size) * size;
  return {
    cidr: `${toAddress(first)}/${bits}`,
    gateway: gateway ?? toAddress(first + 1),
    bits,
    contains: (ip) => /^\d+(\.\d+){3}$/.test(ip) && Math.floor(toNumber(ip) / size) * size === first,
    at: (n) => toAddress(first + n),
  };
};

/** The addresses of a network, or null when it has none (host, none). */
export const rangeOf = (engine: DockerEngine, network: string): Range | null => {
  const n = engine.networks.find((x) => x.name === network);
  const start = subnetOf(engine, network);
  return n?.cidr ? parseRange(n.cidr, n.gateway) : start ? parseRange(`${start}.0.0/16`, n?.gateway) : null;
};

/** Addresses in use on a network, by everyone but this container. */
export const takenOn = (engine: DockerEngine, network: string, c: DockerContainer): Set<string> =>
  new Set(engine.containers.filter((o) => o.id !== c.id && o.status === "running").map((o) => containerIp(o, network)));

/** Give a container an address on each of its networks. .1 is the gateway. */
export const assignAddresses = (engine: DockerEngine, c: DockerContainer): NetworkAttachment[] =>
  attachments(c).map((a) => {
    const range = rangeOf(engine, a.name);
    if (!range) return { ...a, ip: undefined };
    const taken = takenOn(engine, a.name, c).add(range.gateway);
    if (a.ip && (a.fixed || (range.contains(a.ip) && !taken.has(a.ip)))) return a;
    const part = parseRange(engine.networks.find((n) => n.name === a.name)?.ipRange ?? "") ?? range;
    let n = part === range ? 2 : 0;
    while (taken.has(part.at(n))) n++;
    return { ...a, ip: part.at(n) };
  });
