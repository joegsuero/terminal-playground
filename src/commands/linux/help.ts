/** Finding out what there is and how it works: help, man, which, history. */
import { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { STYLE } from "@/lib/screen/frame";
import { page as showText } from "@/lib/screen/pager";
import { gitCode } from "../git/lazy";
import { Manual, manual } from "./manual";
import { err, lines } from "./util";

const TOPICS: [title: string, names: string][] = [
  ["Files", "ls cd pwd mkdir rmdir touch cp mv rm unlink tree find locate updatedb stat file du basename dirname truncate mktemp dd install shred rename rsync ln readlink realpath"],
  ["Permissions and users", "chmod chown chgrp umask sudo su id whoami groups passwd"],
  ["Accounts", "adduser deluser addgroup delgroup useradd usermod userdel groupadd groupdel gpasswd chage visudo who w last users"],
  ["Text", "cat tac head tail less more grep egrep fgrep sed awk sort uniq cut paste tr wc nl rev diff tee xargs patch comm join column fold fmt expand unexpand split csplit shuf tsort look jq"],
  ["Editors", "nano vim vi"],
  ["Archives", "tar gzip gunzip zcat zless zgrep bzip2 bunzip2 bzcat xz unxz xzcat zip unzip"],
  ["Checksums and bytes", "md5sum sha1sum sha224sum sha256sum sha384sum sha512sum b2sum cksum base64 base32 xxd od hexdump hd strings cmp dos2unix unix2dos openssl uuidgen"],
  ["Processes", "ps top htop pstree watch kill killall pgrep pkill pidof jobs fg bg wait sleep timeout nohup setsid nice renice lsof fuser free vmstat uptime"],
  ["System", "uname hostnamectl lsb_release lscpu nproc lsblk df mount umount dmesg tty sync arch"],
  ["Versions", "git"],
  ["Network", "ip ifconfig ping traceroute curl wget dig host nslookup getent hostname ss netstat nc telnet whois ssh scp ssh-keygen"],
  ["Shell and scripts", "echo printf read test export unset env printenv alias unalias source bash sh set type which command history seq expr bc factor numfmt yes date cal envsubst man whatis apropos whereis help clear exit true false"],
  ["Services and logs", "systemctl service journalctl logger nginx"],
  ["Jobs by the clock", "crontab run-parts"],
  ["The shell itself", "break continue declare dirs disown eval exec getopts let local mapfile popd pushd readonly return select shift shopt time trap"],
  ["Packages", "apt apt-get apt-cache dpkg cowsay figlet fortune lolcat sl"],
];

const SHELL_HELP = `The shell:
  cmd1 | cmd2            send the output of one to the next
  cmd > f   cmd >> f     write to a file, add to it
  cmd < f   2> f  2>&1   read a file, save the errors, join both
  a && b   a || b   a; b if a worked, if it failed, always
  $NAME  \${NAME}  $?     a variable, the last exit status
  $(cmd)  $((2 + 3))     the output of a command, arithmetic
  *.txt  file{1..3}      file names by pattern, lists
  if for while case      loops and conditions, here or in a script
  diff <(cmd1) <(cmd2)   the output of a command as if it were a file
  !!  !$  !text  ^a^b    the last command, its last word, one from before, corrected

Keys:
  Tab completes commands, options and files · → takes the suggestion in grey
  Up and Down recall · Ctrl+R searches the history · Alt+. last word of the command before
  Ctrl+A / Ctrl+E start and end · Alt+B / Alt+F a word back and forward
  Ctrl+U / Ctrl+K / Ctrl+W cut · Ctrl+Y pastes it · Ctrl+_ undoes
  Ctrl+C stops · Ctrl+Z suspends (fg goes on) · Ctrl+D ends the input · Ctrl+L clears`;

const PANES_HELP = `
Panes (press Ctrl+B, then):
  %  "  split · arrows move · z zoom · x close · c new window · n p 0-9 switch · ? all keys`;

/** The page `man` and `--help` print, or null for a command without one. */
export const page = (name: string, description: string, own?: Manual): string[] => {
  const m = own ?? manual[name];
  const section = (title: string, rows: [string, string][]) => {
    const width = Math.min(26, Math.max(...rows.map(([a]) => a.length)));
    return ["", title, ...rows.map(([a, b]) => `    ${a.padEnd(width)}  ${b}`)];
  };
  return [
    `${name}: ${description.charAt(0).toLowerCase()}${description.slice(1)}`,
    ...(m ? ["", "USAGE", `    ${m.synopsis}`] : []),
    ...(m?.options ? section("OPTIONS", m.options) : []),
    ...(m ? section("EXAMPLES", m.examples) : []),
  ];
};

/** Descriptions of what the shell itself provides. */
const BUILTINS: Record<string, string> = {
  break: "Leave a loop", continue: "Go on with the next turn of a loop", return: "Leave a function, with a status",
  true: "Do nothing, and do it well", false: "Do nothing, and fail", eval: "Run a text as a command", let: "Do sums with variables", readonly: "Make a variable that cannot change",
  command: "Run a command, ignoring functions", exit: "Leave the shell, with a status",
  jobs: "List what runs in the background", export: "Give a variable to the programs you run", fg: "Bring a job to the foreground", bg: "Let a stopped job go on in the background", read: "Read a line into variables",
  set: "Change how the shell behaves", source: "Run a script in this shell", test: "Check a condition", type: "Say what a name is",
  unset: "Forget a variable", wait: "Wait for the background jobs",
  declare: "Make variables of a kind: lists, numbers, constants", dirs: "List the places pushd remembers", disown: "Let a job outlive the terminal",
  exec: "Become another program, or open files for the shell", getopts: "Read the options of a script", local: "Make a variable of a function",
  mapfile: "Read lines into an array", popd: "Go back to the place pushd left", pushd: "Go to a directory and remember this one",
  select: "Show a menu and ask", shift: "Drop the first arguments", shopt: "Turn on more of the shell", time: "Say how long a command takes", trap: "Run something when a signal comes or the script ends",
};
export const describe = (session: ShellSession, name: string): string | undefined => session.findCommand(name)?.description ?? BUILTINS[name];

export const help: Command = {
  name: "help",
  description: "List the commands, or explain one",
  execute: (args, session: ShellSession) => {
    if (args.length > 0) {
      return args.flatMap((name) => {
        const description = describe(session, name);
        return description ? lines(page(name, description, session.findCommand(name)?.manual)) : [err(`bash: help: no help topics match \`${name}'`)];
      });
    }
    const listed = TOPICS.map(([title, names]) => [title, names.split(" ").filter((n) => describe(session, n))] as const);
    return lines([
      SHELL_HELP,
      ...(session.panes ? [PANES_HELP] : []),
      ...listed.flatMap(([title, names]) => ["", `${title}:`, ...names.map((n) => `  ${n.padEnd(11)} ${describe(session, n)}`)]),
      "",
      "Try `man NAME` or `NAME --help` for options and examples.",
    ]);
  },
};

/** The page with the titles in bold, for the pager. */
const styled = (...about: Parameters<typeof page>) => page(...about).map((l) => (/^[A-Z]+$/.test(l) ? `${STYLE.bold}${l}${STYLE.reset}` : l)).join("\n");

/** Everything with a description: programs and what the shell itself has. */
const described = (session: ShellSession): [name: string, description: string][] =>
  [...new Set([...session.commandNames, ...Object.keys(BUILTINS)])].sort().flatMap((n) => {
    const d = describe(session, n);
    return d ? [[n, d.charAt(0).toLowerCase() + d.slice(1)] as [string, string]] : [];
  });
const summary = ([name, description]: [string, string]) => `${`${name} (1)`.padEnd(20)} - ${description}`;

/** Look in names and descriptions: apropos looks inside them, whatis for the exact name. */
const lookUp = (cmd: "apropos" | "whatis"): Command => ({
  name: cmd,
  description: cmd === "apropos" ? "Find commands by what they do" : "Say in one line what a command does",
  execute: (args, session: ShellSession) => {
    const words = args.filter((a) => !a.startsWith("-"));
    if (words.length === 0) {
      session.status = 1;
      return [err(`${cmd} what?`)];
    }
    const all = described(session);
    return words.flatMap((word) => {
      const found = all.filter(([name, d]) => (cmd === "whatis" ? name === word : `${name} ${d}`.toLowerCase().includes(word.toLowerCase())));
      if (found.length > 0) return lines(found.map(summary));
      session.status = 16;
      return [err(`${word}: nothing appropriate.`)];
    });
  },
});
export const apropos = lookUp("apropos");
export const whatis = lookUp("whatis");

export const man: Command = {
  name: "man",
  description: "Show the manual page of a command",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    // man -k is apropos, and man -f whatis.
    if (args[0] === "-k" || args[0] === "-f") {
      io.write((args[0] === "-k" ? apropos : whatis).execute(args.slice(1), session));
      return session.status;
    }
    const names = args.filter((a) => !/^(-|\d$)/.test(a));
    if (names.length === 0) {
      io.write([err("What manual page do you want?\nFor example, try 'man man'.")]);
      return 1;
    }
    let status = 0;
    const prompt = (name: string) => (line: number, atEnd: boolean) => ` Manual page ${name}(1) ${atEnd ? "(END)" : `line ${line}`} (press h for help or q to quit)`;
    const git = names.some((n) => /^git/.test(n)) && session.findCommand("git") ? yield* gitCode(io) : null;
    const gitManual = (name: string, styled: boolean) => git?.gitManual(name, styled) ?? null;
    // `man git rebase` is the page of git-rebase.
    const pages = names[0] === "git" && names.length === 2 && gitManual(`git-${names[1]}`, false) ? [`git-${names[1]}`] : names;
    for (const name of pages) {
      const description = describe(session, name);
      const command = session.findCommand(name);
      const own = gitManual(name, true);
      if (own) {
        if (!(yield* showText(own, session, io, { prompt: prompt(name) }))) io.write(lines(gitManual(name, false)!.trimEnd().split("\n")));
      } else if (!description) {
        io.write([err(`No manual entry for ${name}`)]);
        status = 16;
      } else if (!(yield* showText(styled(name, description, command?.manual), session, io, { prompt: prompt(name) }))) io.write(lines(page(name, description, command?.manual)));
    }
    return status;
  },
};

export const which: Command = {
  name: "which",
  description: "Show where a program is",
  execute: (args, session: ShellSession) => {
    const names = args.filter((a) => !a.startsWith("-"));
    const found = names.map((n) => session.whereIs(n));
    // Like the real one: silence and status 1 for a name that is not there.
    if (names.length === 0 || found.includes(undefined)) session.status = 1;
    return lines(found.filter((p): p is string => p !== undefined));
  },
};

export const history: Command = {
  name: "history",
  description: "List the commands you have run",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const shell = session.current;
    const all = shell.commandHistory;
    const [flag] = args;
    const refuse = (text: string) => {
      io.write([err(`bash: history: ${text}`)]);
      return 1;
    };
    if (flag === "-c") return shell.setHistory([]);
    if (flag?.startsWith("-d")) {
      const spec = flag.slice(2) || args[1];
      if (!spec) {
        io.write([err("bash: history: -d: option requires an argument\nhistory: usage: history [-c] [-d offset] [n] or history -anrw [filename] or history -ps arg [arg...]")]);
        return 2;
      }
      const range = spec.match(/^(-?\d+)(?:-(-?\d+))?$/);
      if (!range) return refuse(`${spec}: numeric argument required`);
      // Negative numbers count from the end.
      const [first, last = first] = range.slice(1).filter((x) => x !== undefined).map((x) => (Number(x) < 0 ? all.length + Number(x) : Number(x) - 1));
      if (first < 0 || last >= all.length || first > last) return refuse(`${spec}: history position out of range`);
      return shell.setHistory(all.filter((_, i) => i < first || i > last));
    }
    if (flag === "-s") return shell.setHistory([...all, args.slice(1).join(" ")]);
    // It is written after every command, so these have nothing left to do.
    if (/^-[anrw]$/.test(flag ?? "")) return shell.saveHistory();
    if (flag?.startsWith("-")) {
      io.write([err(`bash: history: ${flag}: invalid option\nhistory: usage: history [-c] [-d offset] [n] or history -anrw [filename] or history -ps arg [arg...]`)]);
      return 2;
    }
    if (flag !== undefined && !/^\d+$/.test(flag)) return refuse(`${flag}: numeric argument required`);
    const from = args[0] === undefined ? 0 : Math.max(0, all.length - Number(args[0]));
    io.write(lines(all.slice(from).map((c, i) => `${String(from + i + 1).padStart(5)}  ${c}`)));
  },
};

/** The `help` of a sandbox with a command of its own: alone, it is about that one. */
export const helpWith = (text: string): Command => ({
  ...help,
  execute: (args, session) => (args.length > 0 ? help.execute(args, session) : lines([text, "", "The shell commands work here too (ls, cat, nano, grep, pipes...): `man NAME` explains one."])),
});
