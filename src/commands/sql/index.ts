/** The programs of PostgreSQL that talk to a server. */
import type { PgServer } from "@/lib/pg/server";
import type { Command } from "@/types/types";
import { createdb, dropdb } from "./databases";
import { pgDump } from "./dump";
import { psqlCommand } from "./psql";

export const sqlPrograms = (server: PgServer): Record<string, Command> => ({ psql: psqlCommand(server), createdb: createdb(server), dropdb: dropdb(server), pg_dump: pgDump(server) });
