/** What the instructions of a Dockerfile that only set something (CMD, ENV, HEALTHCHECK...) do to an image. */
import type { HealthOptions } from "@/types/types";
import type { ImageConfig } from "./catalog";
import { assignments, commandForm, Instruction, jsonForm, parseLine, words } from "./dockerfile";
import { signalName } from "./runtime";
import { fail, parseDuration } from "./util";

/** An instruction that is wrong by itself: who reads it knows the file and the line. */
export class Mistake extends Error {}
const wrong = (why: string): never => {
  throw new Mistake(why);
};

/** "80", "53/udp", "8000-8010". */
const addPorts = (config: ImageConfig, specs: string[]) => {
  for (const spec of specs) {
    const [, from, to = from, proto = "tcp"] = spec.match(/^(\d+)(?:-(\d+))?(?:\/(\w+))?$/) ?? wrong(`invalid containerPort: ${spec}`);
    if (!["tcp", "udp", "sctp"].includes(proto.toLowerCase())) wrong(`invalid proto: ${proto}`);
    const ports = Array.from({ length: Number(to) - Number(from) + 1 }, (_, i) => Number(from) + i);
    if (proto.toLowerCase() === "udp") config.udp = [...new Set([...(config.udp ?? []), ...ports])];
    else config.ports = [...new Set([...config.ports, ...ports])];
  }
};

const readHealthcheck = (x: Pick<Instruction, "args" | "flags">): HealthOptions => {
  const [type, ...rest] = x.args.split(" ");
  if (type.toUpperCase() === "NONE") return rest.length > 0 ? wrong("HEALTHCHECK NONE takes no arguments") : { test: ["NONE"] };
  if (type.toUpperCase() !== "CMD") wrong(`Unknown type "${type.toUpperCase()}" in HEALTHCHECK (try CMD)`);
  const command = rest.join(" ").trim();
  if (!command) wrong("Missing command after HEALTHCHECK CMD");
  const time = (flag: string) => {
    if (x.flags[flag] === undefined) return undefined;
    const ms = parseDuration(x.flags[flag]) ?? wrong(`time: ${/^\d+$/.test(x.flags[flag]) ? "missing unit in" : "invalid"} duration "${x.flags[flag]}"`);
    return ms > 0 && ms < 1 ? wrong(`Interval "${flag}" cannot be less than 1ms`) : ms / 1000;
  };
  const { retries } = x.flags;
  if (retries !== undefined && !/^\d+$/.test(retries)) wrong(`strconv.ParseInt: parsing "${retries}": invalid syntax`);
  const list = jsonForm(command);
  const health: HealthOptions = {
    test: list ? ["CMD", ...list] : ["CMD-SHELL", command],
    interval: time("interval"),
    timeout: time("timeout"),
    startPeriod: time("start-period"),
    startInterval: time("start-interval"),
    retries: retries === undefined ? undefined : Number(retries),
  };
  return Object.fromEntries(Object.entries(health).filter(([, v]) => v !== undefined));
};

/** The settings an instruction changes, and what is particular to the image being made. */
export interface Setting {
  config: ImageConfig;
  /** It has a CMD of its own, not only that of its base. */
  ownCommand?: boolean;
  author?: string;
}

/**
 * Do what an instruction says. Those that touch files (RUN, COPY, WORKDIR) and ARG do nothing here.
 * @param value its arguments, with the variables replaced.
 */
export const applyInstruction = (s: Setting, x: Omit<Instruction, "docs" | "line" | "end">, value: string): void => {
  const { config } = s;
  switch (x.name) {
    case "ENV":
      for (const [name, v] of assignments(value)) {
        if (!value.includes("=") && v === "") wrong("ENV must have two arguments");
        config.env = config.env.some((e) => e.startsWith(`${name}=`)) ? config.env.map((e) => (e.startsWith(`${name}=`) ? `${name}=${v}` : e)) : [...config.env, `${name}=${v}`];
      }
      break;
    case "LABEL":
      config.labels = { ...config.labels, ...Object.fromEntries(assignments(value)) };
      break;
    case "MAINTAINER":
      s.author = value;
      break;
    case "EXPOSE":
      addPorts(config, words(value));
      break;
    case "CMD":
      config.cmd = commandForm(x.args, config.shell);
      s.ownCommand = true;
      break;
    case "ENTRYPOINT":
      config.entrypoint = commandForm(x.args, config.shell);
      // The command of the base was meant for the entrypoint of the base.
      if (!s.ownCommand) config.cmd = [];
      break;
    case "HEALTHCHECK":
      config.healthcheck = readHealthcheck(x);
      break;
    case "SHELL":
      config.shell = jsonForm(x.args) ?? wrong("SHELL requires the arguments to be in JSON form");
      break;
    case "STOPSIGNAL":
      if (!signalName(value) && !value.includes("$")) wrong(`Invalid signal: ${value}`);
      config.stopSignal = value;
      break;
    case "USER":
      config.user = value;
      break;
    case "VOLUME":
      config.volumes = [...new Set([...config.volumes, ...(jsonForm(value) ?? words(value))])];
      break;
    case "ONBUILD": {
      const [first] = x.args.split(" ");
      if (/^(ONBUILD|FROM|MAINTAINER)$/i.test(first)) wrong(/^ONBUILD$/i.test(first) ? "Chaining ONBUILD via `ONBUILD ONBUILD` isn't allowed" : `${first.toUpperCase()} isn't allowed as an ONBUILD trigger`);
      config.onbuild = [...(config.onbuild ?? []), x.args];
      break;
    }
  }
};

const CHANGES = new Set(["CMD", "ENTRYPOINT", "ENV", "EXPOSE", "HEALTHCHECK", "LABEL", "ONBUILD", "STOPSIGNAL", "USER", "VOLUME", "WORKDIR"]);

/** --change of `commit` and `import`: one instruction each. */
export const changeConfig = (config: ImageConfig, changes: string[]): void => {
  const setting: Setting = { config, ownCommand: true };
  for (const text of changes) {
    try {
      const x = parseLine(text);
      if (!CHANGES.has(x.name)) fail(`Error response from daemon: ${x.name.toLowerCase()} is not a valid change command`);
      if (x.name === "WORKDIR") config.workdir = x.args.startsWith("/") ? x.args : `${config.workdir}/${x.args}`;
      else applyInstruction(setting, x, x.args);
    } catch (e) {
      if (!(e instanceof Mistake)) throw e;
      fail(`Error response from daemon: ${e.message}`);
    }
  }
};
