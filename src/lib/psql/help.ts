/** \\?, and \\h with the syntax of every command of SQL, as psql 16 prints them. The commands that are not here are left out. */
import type { Psql } from "./psql";
import commands from "./sqlHelp.json";

const COMMANDS = `General
  \\copyright             show PostgreSQL usage and distribution terms
  \\errverbose            show most recent error message at maximum verbosity
  \\g [(OPTIONS)] [FILE]  execute query (and send result to file or |pipe);
                         \\g with no arguments is equivalent to a semicolon
  \\gdesc                 describe result of query, without executing it
  \\gexec                 execute query, then execute each value in its result
  \\gset [PREFIX]         execute query and store result in psql variables
  \\gx [(OPTIONS)] [FILE] as \\g, but forces expanded output mode
  \\q                     quit psql
  \\watch [[i=]SEC] [c=N] execute query every SEC seconds, up to N times

Help
  \\? [commands]          show help on backslash commands
  \\? variables           show help on special variables
  \\h [NAME]              help on syntax of SQL commands, * for all commands

Query Buffer
  \\e [FILE] [LINE]       edit the query buffer (or file) with external editor
  \\ef [FUNCNAME [LINE]]  edit function definition with external editor
  \\ev [VIEWNAME [LINE]]  edit view definition with external editor
  \\p                     show the contents of the query buffer
  \\r                     reset (clear) the query buffer
  \\s [FILE]              display history or save it to file
  \\w FILE                write query buffer to file

Input/Output
  \\copy ...              perform SQL COPY with data stream to the client host
  \\echo [-n] [STRING]    write string to standard output (-n for no newline)
  \\i FILE                execute commands from file
  \\ir FILE               as \\i, but relative to location of current script
  \\o [FILE]              send all query results to file or |pipe
  \\qecho [-n] [STRING]   write string to \\o output stream (-n for no newline)
  \\warn [-n] [STRING]    write string to standard error (-n for no newline)

Conditional
  \\if EXPR               begin conditional block
  \\elif EXPR             alternative within current conditional block
  \\else                  final alternative within current conditional block
  \\endif                 end conditional block

Informational
  (options: S = show system objects, + = additional detail)
  \\d[S+]                 list tables, views, and sequences
  \\d[S+]  NAME           describe table, view, sequence, or index
  \\da[S]  [PATTERN]      list aggregates
  \\dA[+]  [PATTERN]      list access methods
  \\db[+]  [PATTERN]      list tablespaces
  \\dconfig[+] [PATTERN]  list configuration parameters
  \\dD[S+] [PATTERN]      list domains
  \\ddp    [PATTERN]      list default privileges
  \\dE[S+] [PATTERN]      list foreign tables
  \\df[anptw][S+] [FUNCPTRN]
                         list [only agg/normal/procedure/trigger/window] functions
  \\dF[+]  [PATTERN]      list text search configurations
  \\dg[S+] [PATTERN]      list roles
  \\di[S+] [PATTERN]      list indexes
  \\dL[S+] [PATTERN]      list procedural languages
  \\dm[S+] [PATTERN]      list materialized views
  \\dn[S+] [PATTERN]      list schemas
  \\do[S+] [OPPTRN]       list operators
  \\dO[S+] [PATTERN]      list collations
  \\dp[S]  [PATTERN]      list table, view, and sequence access privileges
  \\drg[S] [PATTERN]      list role grants
  \\ds[S+] [PATTERN]      list sequences
  \\dt[S+] [PATTERN]      list tables
  \\dT[S+] [PATTERN]      list data types
  \\du[S+] [PATTERN]      list roles
  \\dv[S+] [PATTERN]      list views
  \\dx[+]  [PATTERN]      list extensions
  \\dy[+]  [PATTERN]      list event triggers
  \\l[+]   [PATTERN]      list databases
  \\sf[+]  FUNCNAME       show a function's definition
  \\sv[+]  VIEWNAME       show a view's definition
  \\z[S]   [PATTERN]      same as \\dp

Formatting
  \\a                     toggle between unaligned and aligned output mode
  \\C [STRING]            set table title, or unset if none
  \\f [STRING]            show or set field separator for unaligned query output
  \\H                     toggle HTML output mode {html}
  \\pset [NAME [VALUE]]   set table output option
                         (border|columns|csv_fieldsep|expanded|fieldsep|
                         fieldsep_zero|footer|format|linestyle|null|
                         numericlocale|pager|pager_min_lines|recordsep|
                         recordsep_zero|tableattr|title|tuples_only)
  \\t [on|off]            show only rows {tuples}
  \\T [STRING]            set HTML <table> tag attributes, or unset if none
  \\x [on|off|auto]       toggle expanded output {expanded}

Connection
  \\c[onnect] {[DBNAME|- USER|- HOST|- PORT|-] | conninfo}
                         connect to new database (currently "{database}")
  \\conninfo              display information about current connection
  \\encoding [ENCODING]   show or set client encoding
  \\password [USERNAME]   securely change the password for a user

Operating System
  \\cd [DIR]              change the current working directory
  \\getenv PSQLVAR ENVVAR fetch environment variable
  \\setenv NAME [VALUE]   set or unset environment variable
  \\timing [on|off]       toggle timing of commands {timing}
  \\! [COMMAND]           execute command in shell or start interactive shell

Variables
  \\prompt [TEXT] NAME    prompt user to set internal variable
  \\set [NAME [VALUE]]    set internal variable, or list all if no parameters
  \\unset NAME            unset (delete) internal variable
`;

const VARIABLES = `List of specially treated variables

psql variables:
Usage:
  psql --set=NAME=VALUE
  or \\set NAME VALUE inside psql

  AUTOCOMMIT
    if set, successful SQL commands are automatically committed
  COMP_KEYWORD_CASE
    determines the case used to complete SQL key words
    [lower, upper, preserve-lower, preserve-upper]
  DBNAME
    the currently connected database name
  ECHO
    controls what input is written to standard output
    [all, errors, none, queries]
  ECHO_HIDDEN
    if set, display internal queries executed by backslash commands;
    if set to "noexec", just show them without execution
  ENCODING
    current client character set encoding
  ERROR
    "true" if last query failed, else "false"
  FETCH_COUNT
    the number of result rows to fetch and display at a time (0 = unlimited)
  HIDE_TABLEAM
    if set, table access methods are not displayed
  HISTCONTROL
    controls command history [ignorespace, ignoredups, ignoreboth]
  HISTFILE
    file name used to store the command history
  HISTSIZE
    maximum number of commands to store in the command history
  HOST
    the currently connected database server host
  IGNOREEOF
    number of EOFs needed to terminate an interactive session
  LASTOID
    value of the last affected OID
  LAST_ERROR_MESSAGE
  LAST_ERROR_SQLSTATE
    message and SQLSTATE of last error, or empty string and "00000" if none
  ON_ERROR_ROLLBACK
    if set, an error doesn't stop a transaction (uses implicit savepoints)
  ON_ERROR_STOP
    stop batch execution after error
  PORT
    server port of the current connection
  PROMPT1
    specifies the standard psql prompt
  PROMPT2
    specifies the prompt used when a statement continues from a previous line
  PROMPT3
    specifies the prompt used during COPY ... FROM STDIN
  QUIET
    run quietly (same as -q option)
  ROW_COUNT
    number of rows returned or affected by last query, or 0
  SERVER_VERSION_NAME
  SERVER_VERSION_NUM
    server's version (in short string or numeric format)
  SHELL_ERROR
    "true" if the last shell command failed, "false" if it succeeded
  SHELL_EXIT_CODE
    exit status of the last shell command
  SHOW_ALL_RESULTS
    show all results of a combined query (\\;) instead of only the last
  SHOW_CONTEXT
    controls display of message context fields [never, errors, always]
  SINGLELINE
    if set, end of line terminates SQL commands (same as -S option)
  SINGLESTEP
    single-step mode (same as -s option)
  SQLSTATE
    SQLSTATE of last query, or "00000" if no error
  USER
    the currently connected database user
  VERBOSITY
    controls verbosity of error reports [default, verbose, terse, sqlstate]
  VERSION
  VERSION_NAME
  VERSION_NUM
    psql's version (in verbose string, short string, or numeric format)
`;

export const commandHelp = (psql: Psql): string => {
  const now = (on: boolean) => `(currently ${on ? "on" : "off"})`;
  const { print } = psql;
  const values: Record<string, string> = {
    html: now(print.format === "html"),
    tuples: now(print.tuplesOnly),
    expanded: `(currently ${print.expanded})`,
    timing: now(psql.timing),
    database: psql.session?.database ?? "",
  };
  return COMMANDS.replace(/\{(\w+)\}/g, (whole, name) => values[name] ?? whole);
};
export const variableHelp = (): string => VARIABLES;

const SQL = commands as unknown as Record<string, [description: string, syntax: string, page: string]>;
export const SQL_COMMANDS = Object.keys(SQL);

const entry = (name: string) => `Command:     ${name}\nDescription: ${SQL[name][0]}\nSyntax:\n${SQL[name][1]}\n\nURL: https://www.postgresql.org/docs/16/${SQL[name][2]}\n\n`;

/** \\h NAME. The last words may be too many: \\h select from is \\h select. */
export const sqlHelp = (topic: string, columns: number): string => {
  if (!topic) {
    const width = Math.max(...SQL_COMMANDS.map((n) => n.length));
    const across = Math.max(1, Math.floor((Math.max(columns, 80) - 1) / (width + 1)));
    const down = Math.ceil(SQL_COMMANDS.length / across);
    const lines = Array.from({ length: down }, (_, r) => `  ${SQL_COMMANDS.filter((_, i) => i % down === r).map((n, i, all) => (i < all.length - 1 ? n.padEnd(width + 1) : n)).join("")}`);
    return `Available help:\n${lines.join("\n")}\n`;
  }
  if (topic === "*") return SQL_COMMANDS.map(entry).join("");
  const words = topic.toUpperCase().trim().split(/\s+/);
  for (const count of [words.length, 2, 1]) {
    if (count > words.length) continue;
    const wanted = words.slice(0, count).join(" ");
    const found = SQL[wanted] ? [wanted] : SQL_COMMANDS.filter((n) => n.startsWith(wanted));
    if (found.length > 0) return found.map(entry).join("");
  }
  return `No help available for "${topic}".\nTry \\h with no arguments to see available help.\n`;
};
