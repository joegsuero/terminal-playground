/** Reads the options of a kubectl command, and what is wrong with them. */
import { KubectlError } from "./context";

export interface Flag {
  short: string;
  name: string;
  /** It takes a value; "?" when it can also go without one. */
  value: boolean | "?";
  /** As the help shows it. */
  fallback: string;
  description: string;
}

/**
 * The lines of a table of flags: "n/namespace= The namespace". A "=" after the
 * name means it takes a value, and what follows it is the usual one; "=?" that
 * it can go without.
 */
export const readFlags = (table: string): Flag[] =>
  table.trim().split("\n").filter(Boolean).map((line) => {
    const [, short, name, value, fallback = "", description] = line.trim().match(/^(\w?)\/([\w-]+)(=\??)?(\S*) (.*)$/)!;
    return { short, name, value: value === "=?" ? "?" : value === "=", fallback, description };
  });

export const GLOBAL = readFlags(`
/as= Username to impersonate for the operation. User could be a regular user or a service account in a namespace.
/cluster= The name of the kubeconfig cluster to use
/context= The name of the kubeconfig context to use
/insecure-skip-tls-verify If true, the server's certificate will not be checked for validity. This will make your HTTPS connections insecure
/kubeconfig= Path to the kubeconfig file to use for CLI requests.
n/namespace= If present, the namespace scope for this CLI request
/request-timeout=0 The length of time to wait before giving up on a single server request.
s/server= The address and port of the Kubernetes API server
/token= Bearer token for authentication to the API server
/user= The name of the kubeconfig user to use
v/v=0 number for the log level verbosity
`);
/** Global options that are read, but would do nothing here. */
const IGNORED = new Set(["cluster", "insecure-skip-tls-verify", "server", "token", "user"]);

export class Flags {
  private readonly given: [string, string | true][] = [];
  readonly args: string[] = [];
  /** What follows "--": the command of `exec` and `run`. */
  rest?: string[];
  /** How many words came before "--". */

  constructor(
    readonly command: string,
    args: string[],
    private readonly known: Flag[],
    /** The first word that is not an option ends them (exec's old form is an error by itself). */
    stopAtWord = false
  ) {
    const all = [...known, ...GLOBAL];
    const see = `\nSee 'kubectl${command ? ` ${command}` : ""} --help' for usage.`;
    const put = (flag: Flag, value: string | true) => {
      if (GLOBAL.includes(flag) && IGNORED.has(flag.name)) throw new KubectlError("", `(--${flag.name} is part of the real kubectl, but this playground does not simulate it: nothing was done)`, true);
      this.given.push([flag.name, value]);
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--") {
        this.rest = args.slice(i + 1);
        break;
      }
      if (a.startsWith("--")) {
        const [name, value] = a.slice(2).split(/=(.*)/s);
        const flag = all.find((f) => f.name === name);
        if (name === "help") {
          this.given.push(["help", true]);
          continue;
        }
        if (!flag) throw new KubectlError(`unknown flag: --${name}${see}`);
        if (!flag.value) {
          if (value !== undefined && !/^(true|false|1|0|t|f)$/i.test(value)) throw new KubectlError(`invalid argument "${value}" for "${flag.short ? `-${flag.short}, ` : ""}--${name}" flag: strconv.ParseBool: parsing "${value}": invalid syntax${see}`);
          put(flag, value === undefined || /^(true|1|t)$/i.test(value) ? true : "false");
        } else if (value !== undefined) put(flag, value);
        else if (flag.value === "?") put(flag, true);
        else if (i + 1 >= args.length) throw new KubectlError(`flag needs an argument: --${name}${see}`);
        else put(flag, args[++i]);
      } else if (a.startsWith("-") && a.length > 1) {
        for (let j = 1; j < a.length; j++) {
          const c = a[j];
          const flag = all.find((f) => f.short === c);
          if (!flag && c === "h") {
            this.given.push(["help", true]);
            continue;
          }
          if (!flag) throw new KubectlError(`unknown shorthand flag: '${c}' in ${a}${see}`);
          if (!flag.value) {
            put(flag, true);
            continue;
          }
          const glued = a.slice(j + 1).replace(/^=/, "");
          if (glued) put(flag, glued);
          else if (i + 1 >= args.length) throw new KubectlError(`flag needs an argument: '${c}' in ${a}${see}`);
          else put(flag, args[++i]);
          break;
        }
      } else {
        this.args.push(a);
        if (stopAtWord) {
          this.args.push(...args.slice(i + 1));
          break;
        }
      }
    }
  }

  has(name: string): boolean {
    const last = this.given.filter(([n]) => n === name).pop();
    return last !== undefined && last[1] !== "false";
  }
  /** Someone wrote it, even to say no: --wait=false. */
  isSet(name: string): boolean {
    return this.given.some(([n]) => n === name);
  }
  get(name: string): string | undefined {
    const last = this.given.filter(([n]) => n === name).pop();
    return last && (last[1] === true ? "" : last[1]);
  }
  /** Every value, those with commas taken apart. */
  all(name: string): string[] {
    return this.given.filter(([n, v]) => n === name && v !== true).flatMap(([, v]) => v as string);
  }
  list(name: string): string[] {
    return this.all(name).flatMap((v) => v.split(","));
  }
  /** A whole number, or the error the real one gives. */
  number(name: string): number | undefined {
    const value = this.get(name);
    if (value === undefined) return undefined;
    if (!/^[+-]?\d+$/.test(value)) {
      const { short } = this.known.find((f) => f.name === name)!;
      throw new KubectlError(`invalid argument "${value}" for "${short ? `-${short}, ` : ""}--${name}" flag: strconv.ParseInt: parsing "${value}": invalid syntax\nSee 'kubectl ${this.command} --help' for usage.`);
    }
    return Number(value);
  }
  /** "30s", "2m", "1h30m" -> milliseconds. */
  duration(name: string, value = this.get(name)): number | undefined {
    if (value === undefined) return undefined;
    if (value === "0") return 0;
    const parts = value.match(/\d+(\.\d+)?(ms|h|m|s)/g);
    const sign = value.startsWith("-") ? -1 : 1;
    if (!parts || parts.join("") !== value.replace(/^-/, "")) throw new KubectlError(`invalid argument "${value}" for "--${name}" flag: time: ${/^\d+$/.test(value) ? `missing unit in duration "${value}"` : `invalid duration "${value}"`}\nSee 'kubectl ${this.command} --help' for usage.`);
    return sign * parts.reduce((n, p) => n + parseFloat(p) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[p.replace(/[\d.]/g, "") as "s"], 0);
  }
}
