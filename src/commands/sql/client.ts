/** What the programs of PostgreSQL share: their options, and how they reach the server. */
import type { Report } from "@/lib/pg/protocol";
import { LoadError, PgError, PgServer, PgSession } from "@/lib/pg/server";
import { noteLine, ProcessIO, rawText, Running, settled } from "@/lib/process";
import { unreachable } from "@/lib/psql/commands";
import { connectionProblem, SOCKET_DIR } from "@/lib/psql/psql";
import { describeReport } from "@/lib/psql/report";
import type { ShellSession } from "@/lib/ShellSession";
import { FlagSpec, parseFlags, ParsedFlags } from "../linux/util";

/** The options every client takes: where the server is and who asks. */
export const CONNECTION: Required<FlagSpec> = { bool: "wW", value: "hpU", long: ["no-password", "password"], longValue: ["host", "port", "username"] };

export const problemOf = (r: Report) => describeReport(r, "").trimEnd();
export const complain = (io: ProcessIO, text: string) => io.write([rawText(`${text}\n`, "error")]);

/** Read the options. Null when there is nothing left to do, with the status in `session.status`. */
export const readOptions = (name: string, args: string[], spec: FlagSpec, usage: string, session: ShellSession, io: ProcessIO): ParsedFlags | null => {
  const merged = (key: keyof FlagSpec) => (typeof CONNECTION[key] === "string" ? `${CONNECTION[key]}${spec[key] ?? ""}` : [...CONNECTION[key], ...((spec[key] as string[]) ?? [])]);
  const f = parseFlags(args, { bool: `${merged("bool")}V?`, value: merged("value") as string, long: [...(merged("long") as string[]), "version", "help"], longValue: merged("longValue") as string[] });
  const problem = f.unknown ? (f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`) : f.lacks ? (f.lacks.startsWith("--") ? `option '${f.lacks}' requires an argument` : `option requires an argument -- '${f.lacks}'`) : null;
  session.status = problem ? 1 : 0;
  if (problem) {
    complain(io, `${name}: ${problem}\n${name}: hint: Try "${name} --help" for more information.`);
    return null;
  }
  if (f.has("?", "help")) io.write([rawText(usage)]);
  else if (f.has("V", "version")) io.write([rawText(`${name} (PostgreSQL) 16.16\n`)]);
  else {
    session.status = undefined;
    return f;
  }
  return null;
};

export interface Address {
  user: string;
  database?: string;
}

/** Who and where, from the options, a connection string and the environment. Or why there is no server there. */
export const addressOf = (session: ShellSession, f: ParsedFlags, name: string | undefined): Address | { problem: string } => {
  const { envVars } = session;
  const url = name?.match(/^postgres(?:ql)?:\/\/(?:([^:@/]+)(?::[^@]*)?@)?([^:/?]*)(?::(\d+))?(?:\/([^?]*))?/);
  const words = !url && name?.includes("=") ? Object.fromEntries([...name.matchAll(/(\w+)\s*=\s*('(?:[^']|\\')*'|\S+)/g)].map(([, k, v]) => [k, v.replace(/^'|'$/g, "")])) : undefined;
  const host = f.get("h", "host") ?? (url?.[2] || words?.host || envVars.PGHOST || SOCKET_DIR);
  const port = f.get("p", "port") ?? url?.[3] ?? words?.port ?? envVars.PGPORT ?? "5432";
  if (![SOCKET_DIR, "localhost", "127.0.0.1", "/tmp"].includes(host) || port !== "5432") return { problem: unreachable(host, port) };
  const user = f.get("U", "username") ?? url?.[1] ?? words?.user ?? envVars.PGUSER ?? session.user.name;
  const database = url ? url[4] || undefined : words ? words.dbname : name;
  return { user, database: database ?? envVars.PGDATABASE };
};

/** Start the server if nobody has yet, saying so. Returns whether it runs. */
export function* ready(name: string, server: PgServer, io: ProcessIO): Running<boolean> {
  if (server.running) return true;
  if (io.interpreter.isLive(io, true)) io.write([noteLine("Starting PostgreSQL… The first time it has a few megabytes to download.")]);
  try {
    yield* settled(server.start());
    return true;
  } catch (e) {
    if (!(e instanceof LoadError)) throw e;
    complain(io, `${name}: error: ${connectionProblem(`No such file or directory\n\tIs the server running locally and accepting connections on that socket?`)}`);
    io.write([noteLine(`PostgreSQL could not start: ${e.message}. The first time it has a few megabytes to download: check your connection and run ${name} again. If it still fails, reload the page.`)]);
    return false;
  }
}

/** A session for a program that asks a few things and ends. Null after an error, which it has printed. */
export function* connect(name: string, session: ShellSession, server: PgServer, f: ParsedFlags, database: string | undefined, io: ProcessIO): Running<PgSession | null> {
  const address = addressOf(session, f, database);
  if ("problem" in address) {
    complain(io, `${name}: error: ${address.problem}`);
    return null;
  }
  if (!(yield* ready(name, server, io))) return null;
  try {
    return yield* settled(server.connect(address.user, address.database ?? address.user));
  } catch (e) {
    if (!(e instanceof PgError)) throw e;
    complain(io, `${name}: error: ${connectionProblem(problemOf(e.report))}`);
    return null;
  }
}

