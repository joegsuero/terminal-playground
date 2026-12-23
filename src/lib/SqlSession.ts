/** The SQL environment: a shell on a computer with PostgreSQL, where every pane opens in psql. */
import { help as shellHelp } from "@/commands/linux/help";
import { lines } from "@/commands/linux/util";
import { sqlPrograms } from "@/commands/sql";
import type { Command } from "@/types/types";
import { ANSI } from "./ansi";
import type { Completer } from "./complete";
import { SQL_HOSTNAME } from "./pg/host";
import type { PgServer } from "./pg/server";
import { ShellSession } from "./ShellSession";
import type { VirtualFileSystem } from "./vfs";

const HELP = `PostgreSQL is running on this computer. These programs talk to it:
  psql                      open the database shop: type SQL, \\? for help, \\q to leave
  psql -c 'SELECT 1'        run one thing and end
  psql -f FILE              run a file of SQL
  psql -l                   list the databases
  createdb NAME, dropdb NAME
  pg_dump -s                write a database as SQL

The shell commands work here too (ls, cat, nano, grep, pipes...): \`man NAME\` explains one.`;

const help: Command = { ...shellHelp, execute: (args, session) => (args.length > 0 ? shellHelp.execute(args, session) : lines([HELP])) };

export class SqlSession extends ShellSession {
  readonly startWith = "psql";
  private readonly programs: Record<string, Command>;

  constructor(vfs: VirtualFileSystem, readonly server: PgServer) {
    super(vfs, { hostname: SQL_HOSTNAME });
    this.programs = sqlPrograms(server);
  }

  protected programNames(): string[] {
    return ["psql", "createdb", "dropdb", "pg_dump", ...super.programNames()];
  }

  protected programCode(name: string): Command | undefined {
    if (name === "help") return help;
    // The shell looks for its programs while it is being made.
    return this.programs && Object.hasOwn(this.programs, name) ? this.programs[name] : super.programCode(name);
  }

  welcome(narrow = false): string {
    return (
      ANSI.bold + "SQL sandbox" + ANSI.reset +
      ANSI.dim + " — a real PostgreSQL in your browser, with a coffee shop to query." + ANSI.reset + "\r\n" +
      ANSI.dim + "Type " + ANSI.reset + ANSI.brightCyan + "\\d" + ANSI.reset +
      ANSI.dim + " to see the tables · " + ANSI.reset + ANSI.brightCyan + "\\?" + ANSI.reset +
      ANSI.dim + " for help · " + ANSI.reset + ANSI.brightCyan + "\\q" + ANSI.reset +
      ANSI.dim + (narrow ? " leaves psql. " : " leaves psql for the shell. ") +
      (narrow ? "Leave a long answer with " : "A long answer opens in a pager: leave it with ") + ANSI.reset + ANSI.brightCyan + "q" + ANSI.reset + ANSI.dim + "." + ANSI.reset +
      "\r\n\r\n"
    );
  }

  protected readonly completers: Record<string, Completer> = {
    psql: ({ words }) => (/^-(?:c|U|h|p|P|v)$/.test(words[words.length - 1] ?? "") ? [] : "files"),
  };
}
