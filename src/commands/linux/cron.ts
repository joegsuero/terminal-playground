/** Jobs that start by themselves: the crontab of each user. The clock is in lib/cron.ts. */
import { Command } from "@/types/types";
import { findUser } from "@/lib/access";
import { CRONTABS, parseCrontab } from "@/lib/cron";
import type { ProcessIO, Running } from "@/lib/process";
import { hasScreen } from "@/lib/screen/frame";
import type { ShellSession } from "@/lib/ShellSession";
import { newDirectory, newFile } from "@/lib/vfs";
import { chosenEditor, openEditor } from "./editors";
import { ask, badFlag, err, info, lines, note, parseFlags, text } from "./util";

const TEMPLATE = `# Edit this file to introduce tasks to be run by cron.
# 
# Each task to run has to be defined through a single line
# indicating with different fields when the task will be run
# and what command to run for the task
# 
# To define the time you can provide concrete values for
# minute (m), hour (h), day of month (dom), month (mon),
# and day of week (dow) or use '*' in these fields (for 'any').
# 
# Notice that tasks will be started based on the cron's system
# daemon's notion of time and timezones.
# 
# Output of the crontab jobs (including errors) is sent through
# email to the user the crontab file belongs to (unless redirected).
# 
# For example, you can run a backup of all your user accounts
# at 5 a.m every week with:
# 0 5 * * 1 tar -zcf /var/backups/home.tgz /home/
# 
# For more information see the manual pages of crontab(5) and cron(8)
# 
# m h  dom mon dow   command
`;

const USAGE = `usage:	crontab [-u user] file
	crontab [ -u user ] [ -i ] { -e | -l | -r }
		(default operation is replace, per 1003.2)
	-e	(edit user's crontab)
	-l	(list user's crontab)
	-r	(delete user's crontab)
	-i	(prompt before deleting user's crontab)`;

/** What is wrong with a crontab, as crontab says it, or null. */
const wrongWith = (content: string, name: string): string | null => {
  const { problem } = parseCrontab(content);
  if (problem) return `"${name}":${problem.line}: ${problem.reason}\nerrors in crontab file, can't install.`;
  return content !== "" && !content.endsWith("\n") ? "new crontab file is missing newline before EOF, can't install." : null;
};

export const crontab: Command = {
  name: "crontab",
  description: "Run commands by the clock: list, edit or remove your jobs",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { vfs, machine, user: me } = session;
    const f = parseFlags(args, { bool: "elri", value: "u" });
    const fail = (message: string) => {
      io.write([err(message)]);
      return 1;
    };
    const misused = (why: string) => fail(`crontab: usage error: ${why}\n${USAGE}`);
    if (f.unknown) return fail(`crontab: invalid option -- '${f.unknown.replace(/^-+/, "")}'\ncrontab: usage error: unrecognized option\n${USAGE}`);
    const actions = ["e", "l", "r"].filter((c) => f.has(c));
    if (actions.length > 1) return misused("only one operation permitted");
    const name = f.get("u") ?? me.name;
    if (me.uid !== 0 && name !== me.name) return fail("must be privileged to use -u");
    if (!findUser(vfs, name)) return fail(`crontab:  user \`${name}' unknown`);
    if (actions.length === 0 && f.operands.length !== 1) return misused("file name or - (for stdin) must be specified");

    const path = `${CRONTABS}/${name}`;
    const kept = vfs.stat(path)?.content;
    const { pid } = machine.asking ?? session;
    const log = (what: string) => machine.journal.write({ who: "crontab", pid, text: `(${me.name}) ${what} (${name})`, unit: "cron.service" });
    const install = (content: string) => {
      vfs.put(path, newFile("", content, name, "-rw-------", "crontab"));
      log("REPLACE");
      if (!machine.services?.isActive("cron.service")) io.write([note(`cron is not running, so nothing will start these jobs${machine.services ? ": sudo systemctl start cron" : ". In a container, only its own program runs"}`)]);
    };

    if (f.has("l")) {
      log("LIST");
      if (kept === undefined) return fail(`no crontab for ${name}`);
      return void io.write(text(kept));
    }
    if (f.has("r")) {
      if (f.has("i")) {
        let answer = "";
        while (!/^[yn]/i.test(answer)) answer = (yield* ask(io, `crontab: really delete ${name}'s crontab? (y/n) `)) ?? "n";
        if (/^n/i.test(answer)) return;
      }
      log("DELETE");
      return vfs.remove(path) ? undefined : fail(`no crontab for ${name}`);
    }
    if (!f.has("e")) {
      const [from] = f.operands;
      const read = from === "-" ? { content: io.in ? io.in.rest() : yield* typedLines(io) } : session.readForRedirect(from);
      if ("error" in read) return fail(`${from}: ${read.error}`);
      const wrong = wrongWith(read.content, from);
      return wrong ? fail(wrong) : install(read.content);
    }

    if (io.in !== null || !hasScreen(io)) return fail("crontab: the output is not a terminal");
    log("BEGIN EDIT");
    if (kept === undefined) io.write([info(`no crontab for ${name} - using an empty one`)]);
    const before = kept ?? TEMPLATE;
    const directory = `/tmp/crontab.${Math.random().toString(36).slice(2, 8).padEnd(6, "x")}`;
    const copy = `${directory}/crontab`;
    vfs.put(directory, newDirectory("", "drwx------", me.name));
    vfs.put(copy, newFile("", before, me.name, "-rw-------"));
    try {
      for (;;) {
        yield* openEditor(session, chosenEditor(session), copy);
        const content = vfs.stat(copy)?.content ?? "";
        if (content === before) return void io.write([info("No modification made")]);
        io.write([info("crontab: installing new crontab")]);
        const wrong = wrongWith(content, copy);
        if (!wrong) return install(content);
        io.write([err(wrong)]);
        let answer = "";
        while (!/^[yn]/i.test(answer)) answer = (yield* ask(io, "Do you want to retry the same edit? (y/n) ")) ?? "n";
        if (/^n/i.test(answer)) return 1;
      }
    } finally {
      log("END EDIT");
      vfs.remove(directory, true);
    }
  },
};

/** What someone types until Ctrl+D. */
function* typedLines(io: ProcessIO): Running<string> {
  let typed = "";
  for (let line = yield* ask(io, ""); line !== null; line = yield* ask(io, "")) typed += `${line}\n`;
  return typed;
}

export const runParts: Command = {
  name: "run-parts",
  description: "Run the programs of a directory, one after another",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "v", long: ["test", "list", "report", "verbose", "exit-on-error"] });
    const [directory] = f.operands;
    if (f.unknown || !directory) {
      io.write([f.unknown ? badFlag("run-parts", f.unknown) : err("run-parts: missing operand\nTry `run-parts --help' for more information.")]);
      return 1;
    }
    if (!session.can(directory, "r") || !session.isDirectory(directory)) {
      io.write([err(`run-parts: failed to open directory ${directory}: ${session.whyMissing(directory)}`)]);
      return 1;
    }
    let status = 0;
    // Names with a dot are left out: script.sh never runs.
    for (const { name } of session.getDirectory(directory).filter((i) => /^[\w-]+$/.test(i.name)).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = `${directory.replace(/(.)\/+$/, "$1")}/${name}`;
      if (session.isDirectory(path)) continue;
      if (f.has("list")) io.write(lines([path]));
      if (f.has("list") || !session.can(path, "x")) continue;
      if (f.has("test")) {
        io.write(lines([path]));
        continue;
      }
      if (f.has("v", "verbose")) io.write([info(`run-parts: executing ${path}`)]);
      const code = yield* io.interpreter.call([path], f.has("report") ? { ...io, out: titled(io, path) } : io, { functions: false });
      if (code === 0) continue;
      io.write([err(`run-parts: ${path} exited with return code ${code}`)]);
      status = code;
      if (f.has("exit-on-error")) break;
    }
    return status;
  },
};

/** An output that says whose it is before the first line. */
const titled = (io: ProcessIO, path: string) => {
  let said = false;
  return {
    write: (line: Parameters<ProcessIO["out"]["write"]>[0]) => {
      if (!said) io.out.write(lines([`${path}:`])[0]);
      said = true;
      io.out.write(line);
    },
  };
};
