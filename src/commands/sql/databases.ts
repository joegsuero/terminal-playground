/** createdb and dropdb. */
import { ConnectionLost, PgServer, PgSession } from "@/lib/pg/server";
import { ProcessIO, rawText, Running, settled } from "@/lib/process";
import { quoteLiteral, quoteName } from "@/lib/psql/scan";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { confirm, FlagSpec } from "../linux/util";
import { complain, connect, problemOf, readOptions } from "./client";
import { CREATEDB_USAGE, DROPDB_USAGE } from "./usage";

const named = (name: string) => (/^[a-z_][a-z0-9_]*$/.test(name) ? name : quoteName(name));

/** Run each statement, showing it with -e. Returns whether all went well. */
function* runAll(session: PgSession, statements: string[], echo: boolean, io: ProcessIO, failure: string): Running<boolean> {
  if (echo) io.write([rawText("SELECT pg_catalog.set_config('search_path', '', false);\n")]);
  for (const sql of statements) {
    if (echo) io.write([rawText(`${sql}\n`)]);
    const answer = yield* settled(session.query(sql));
    for (const n of answer.results.flatMap((r) => r.notices)) io.write([{ ...rawText(`${problemOf(n)}\n`, "error"), info: true }]);
    const error = answer.results.find((r) => r.error)?.error;
    if (!error) continue;
    complain(io, `${failure}: ${problemOf(error)}`);
    return false;
  }
  return true;
}

const program = (server: PgServer, name: string, description: string, spec: FlagSpec, usage: string, body: (io: ProcessIO, session: ShellSession, f: NonNullable<ReturnType<typeof readOptions>>) => Running<{ statements: string[]; failure: string } | null>): Command => ({
  name,
  description,
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = readOptions(name, args, { ...spec, longValue: [...(spec.longValue ?? []), "maintenance-db"] }, usage, session, io);
    if (!f) return;
    const work = yield* body(io, session, f);
    if (!work) return 1;
    const connection = yield* connect(name, session, server, f, f.get("maintenance-db") ?? "postgres", io);
    if (!connection) return 1;
    try {
      return (yield* runAll(connection, work.statements, f.has("e", "echo"), io, `${name}: error: ${work.failure}`)) ? 0 : 1;
    } catch (e) {
      if (!(e instanceof ConnectionLost)) throw e;
      complain(io, `${name}: error: ${work.failure}: server closed the connection unexpectedly`);
      return 1;
    } finally {
      void connection.close();
    }
  },
});

export const createdb = (server: PgServer) =>
  program(server, "createdb", "Make a new database", { bool: "e", value: "OT", long: ["echo"], longValue: ["owner", "template"] }, CREATEDB_USAGE, function* (io, session, f) {
    const [name = session.envVars.PGDATABASE ?? session.envVars.PGUSER ?? session.user.name, comment, extra] = f.operands;
    if (extra !== undefined) {
      complain(io, `createdb: error: too many command-line arguments (first is "${extra}")\ncreatedb: hint: Try "createdb --help" for more information.`);
      return null;
    }
    const [owner, template] = [f.get("O", "owner"), f.get("T", "template")];
    return {
      statements: [`CREATE DATABASE ${named(name)}${owner ? ` OWNER ${named(owner)}` : ""}${template ? ` TEMPLATE ${named(template)}` : ""};`, ...(comment === undefined ? [] : [`COMMENT ON DATABASE ${named(name)} IS ${quoteLiteral(comment).trim()};`])],
      failure: "database creation failed",
    };
  });

export const dropdb = (server: PgServer) =>
  program(server, "dropdb", "Remove a database", { bool: "efi", long: ["echo", "force", "interactive", "if-exists"] }, DROPDB_USAGE, function* (io, session, f) {
    const [name] = f.operands;
    if (name === undefined) {
      complain(io, `dropdb: error: missing required argument database name\ndropdb: hint: Try "dropdb --help" for more information.`);
      return null;
    }
    if (f.has("i", "interactive")) {
      io.write([rawText(`Database "${name}" will be permanently removed.\n`)]);
      if (!(yield* confirm("Are you sure? (y/n) ", session, io))) return null;
    }
    return { statements: [`DROP DATABASE ${f.has("if-exists") ? "IF EXISTS " : ""}${named(name)}${f.has("f", "force") ? " WITH (FORCE)" : ""};`], failure: "database removal failed" };
  });
