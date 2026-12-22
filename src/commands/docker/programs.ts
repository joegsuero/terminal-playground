/** The programs well-known images bring: their servers, and the clients of those. */
import type { ContainerSession } from "@/lib/ContainerSession";
import { findUser } from "@/lib/access";
import { FOREVER } from "@/lib/process";
import { reply } from "@/lib/web";
import type { Command } from "@/types/types";
import { lines, parseFlags } from "@/commands/linux/util";
import { apps } from "./apps";
import { HELLO } from "./catalog";
import { program } from "./databases";
import { mysqlPrograms, prepareMysql } from "./mysql";
import { nginx, NGINX_SETUP } from "./nginx";
import { packageManagers } from "./packages";
import { postgresPrograms, preparePostgres } from "./postgres";
import { redisPrograms } from "./redis";
import { parseBytes } from "./util";
import { say, serve, stamp, takes } from "./serve";

// ---- stress -------------------------------------------------------------------------

/** What people use to see what --memory and --cpus do. */
const stress = program("stress", "Keep the processor and the memory busy", function* (args, session, io) {
  const f = parseFlags(args, { bool: "vq", value: "citmd", long: ["verbose", "quiet"], longValue: ["cpu", "io", "vm", "vm-bytes", "vm-hang", "vm-keep", "timeout", "hdd"] });
  const n = (...names: string[]) => Number(f.get(...names) ?? 0);
  const [cpu, vm] = [n("c", "cpu"), n("m", "vm")];
  if (args.length === 0) {
    io.write(lines(["`stress' imposes certain types of compute stress on your system\n\nUsage: stress [OPTION [ARG]] ...\n -c, --cpu N        spawn N workers spinning on sqrt()\n -m, --vm N         spawn N workers spinning on malloc()/free()\n     --vm-bytes B   malloc B bytes per vm worker (default is 256MB)\n -t, --timeout N    timeout after N seconds\n\nExample: stress --cpu 8 --io 4 --vm 2 --vm-bytes 128M --timeout 10s"]));
    return;
  }
  say(io.out, `stress: info: [${session.pid}] dispatching hogs: ${cpu} cpu, ${n("i", "io")} io, ${vm} vm, ${n("d", "hdd")} hdd`);
  takes(session, 1 + (vm * (parseBytes(f.get("vm-bytes") ?? "256m") ?? 0)) / 1024 ** 2);
  session.process.busy = cpu + vm;
  const seconds = parseFloat(f.get("t", "timeout") ?? "") || undefined;
  yield { wait: seconds === undefined ? FOREVER : seconds * 1000 };
  say(io.out, `stress: info: [${session.pid}] successful run completed in ${seconds}s`);
});

// ---- The rest -----------------------------------------------------------------------

const httpd = program("httpd-foreground", "Apache web server", function* (_args, session, io) {
  const version = session.envVars.HTTPD_VERSION ?? "2.4.58";
  const log = (text: string) => say(io.err, `[${new Date().toUTCString().replace(/,| GMT/g, "")}] ${text}`);
  log(`[mpm_event:notice] [pid ${session.pid}:tid 1] AH00489: Apache/${version} (Unix) configured -- resuming normal operations`);
  log(`[core:notice] [pid ${session.pid}:tid 1] AH00094: Command line: 'httpd -D FOREGROUND'`);
  const answer = {
    answer: ({ path, method, from }: { path: string; method: string; from: string }) => {
      const file = session.getFile(`/usr/local/apache2/htdocs${path === "/" ? "/index.html" : path.split("?")[0]}`);
      const res = file?.type === "file" ? reply(200, "text/html", file.content ?? "") : reply(404, "text/html", "<html><head>\n<title>404 Not Found</title>\n</head><body>\n<h1>Not Found</h1>\n<p>The requested URL was not found on this server.</p>\n</body></html>\n");
      say(io.out, `${from} - - [${stamp.access()}] "${method} ${path} HTTP/1.1" ${res.status} ${res.body.length}`);
      return res;
    },
  };
  return yield* serve(session, 80, answer, () => log("[mpm_event:notice] AH00492: caught SIGWINCH, shutting down gracefully"));
});

/** The script of an image goes on as another user: a server does not run as root. */
const become = (session: ContainerSession, name: string) => {
  const user = session.user.uid === 0 && findUser(session.vfs, name);
  if (!user) return;
  session.user = user;
  session.process.user = name;
};

/** The script most images start with: it prepares things, then runs the command. */
const entrypoint = program("docker-entrypoint.sh", "Prepare the container and run its command", function* (args, session, io) {
  let command = args;
  // `docker run postgres -c max_connections=200` gives options to the server.
  const own = ["postgres", "mysqld", "mariadbd", "redis-server"].find((p) => session.findBinary(p));
  if (own && (args[0]?.startsWith("-") || (own === "redis-server" && args[0]?.endsWith(".conf")))) command = [own, ...args];
  let status: number;
  switch (command[0]) {
    case "nginx":
      say(io.out, NGINX_SETUP);
      break;
    case "postgres":
      status = yield* preparePostgres(session, io);
      if (status !== 0) return status;
      become(session, "postgres");
      break;
    case "mysqld":
    case "mariadbd":
      if (!(yield* prepareMysql(session, io))) return 1;
      become(session, "mysql");
      break;
    case "redis-server":
      become(session, "redis");
      break;
    case undefined:
      return 0;
    default:
      // `docker run node app.js` means `node app.js`.
      if (session.findBinary("node") && (args[0].startsWith("-") || !session.isProgram(args[0]))) command = ["node", ...args];
  }
  if (!session.isProgram(command[0])) {
    say(io.err, `/usr/local/bin/docker-entrypoint.sh: line 11: exec: ${command[0]}: not found`);
    return 127;
  }
  // It becomes the program: there is one process, and not two.
  session.process.command = command.join(" ");
  return yield* io.interpreter.call(command, io, { functions: false });
});

const hello = program("hello", "Say that Docker works", function* (_args, _session, io) {
  say(io.out, HELLO.replace(/\n$/, ""));
});

/** A server this playground only knows by name. */
export const generic = (name: string): Command =>
  program(name, "Server", function* (_args, session, io) {
    say(io.out, `Starting ${name}...\n${name} is ready`);
    const [port] = session.ports;
    return yield* serve(session, port ?? 80, { answer: () => reply(200, "text/plain", `${name} (simulated)\n`) }, () => say(io.out, `${name} is shutting down`));
  });

export const programs: Record<string, Command> = {
  ...packageManagers,
  ...apps,
  nginx,
  ...postgresPrograms,
  ...mysqlPrograms,
  ...redisPrograms,
  "httpd-foreground": httpd,
  "docker-entrypoint.sh": entrypoint,
  hello,
  stress,
};
