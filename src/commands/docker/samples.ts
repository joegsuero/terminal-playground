/** The small programs the documentation of Kubernetes is written with: servers that say who they are. */
import type { ContainerSession } from "@/lib/ContainerSession";
import { FOREVER, Interrupt } from "@/lib/process";
import { reply, WebRequest, WebResponse } from "@/lib/web";
import { BINARY } from "@/lib/vfs";
import type { Command } from "@/types/types";
import { err, note, parseFlags } from "@/commands/linux/util";
import { program } from "./databases";
import { say, serve, stamp, takes } from "./serve";

const text = (body: string, status = 200): WebResponse => reply(status, "text/plain; charset=utf-8", body);
/** What an image writes after the mark of a program: here, its version. */
const versionOf = (session: ContainerSession, path: string) => session.vfs.stat(path)?.content?.slice(BINARY.length) || "1.0.0";
/** I0110 09:00:00.000000       1 log.go:245] */
const klog = (at: string) => {
  const d = new Date().toISOString();
  return `I${d.slice(5, 7)}${d.slice(8, 10)} ${d.slice(11, 23)}000       1 ${at}]`;
};

/** gcr.io/google-samples/hello-app */
const helloApp = program("hello-app", "Say hello, with the version and the name of the computer", function* (_args, session, io) {
  const port = Number(session.envVars.PORT || 8080);
  takes(session, 3);
  say(io.err, `${stamp.nginx()} Server listening on port ${port}`);
  return yield* serve(session, port, {
    answer: ({ path }) => {
      say(io.err, `${stamp.nginx()} Serving request: ${path.split("?")[0]}`);
      return text(`Hello, world!\nVersion: ${versionOf(session, "/hello-app")}\nHostname: ${session.envVars.HOSTNAME}\n`);
    },
  });
});

/** gcr.io/google-samples/kubernetes-bootcamp: the one of the interactive tutorials. */
const bootcamp = program("bootcamp", "Say hello, with the version and the name of the pod", function* (_args, session, io) {
  const host = session.envVars.HOSTNAME;
  session.process.command = "node server.js";
  takes(session, 28);
  say(io.out, `Kubernetes Bootcamp App Started At: ${new Date().toISOString()} | Running On:  ${host}`);
  let total = 0;
  const since = Date.now();
  return yield* serve(session, 8080, {
    answer: () => {
      say(io.out, `Running On: ${host} | Total Requests: ${++total} | App Uptime: ${(Date.now() - since) / 1000} seconds | Log Time: ${new Date().toISOString()}`);
      return text(`Hello Kubernetes bootcamp! | Running on: ${host} | v=${versionOf(session, "/bootcamp").split(".")[0]}\n`);
    },
  });
});

/** hashicorp/http-echo */
const httpEcho = program("http-echo", "Answer every request with the same text", function* (args, session, io) {
  const f = parseFlags(args.map((a) => a.replace(/^-(?=\w{2})/, "--")), { long: ["version"], longValue: ["listen", "text", "status-code"] });
  if (f.unknown) {
    say(io.err, `flag provided but not defined: ${f.unknown.replace(/^--/, "-")}\nUsage of http-echo:\n  -listen string\n    \taddress and port to listen (default ":5678")\n  -status-code int\n    \thttp response code, e.g.: 200 (default 200)\n  -text string\n    \ttext to put on the webpage\n  -version\n    \tdisplay version information`);
    return 127;
  }
  const body = f.get("text") ?? session.envVars.ECHO_TEXT;
  if (!body) {
    say(io.err, "Missing -text option!");
    return 127;
  }
  const listen = f.get("listen") ?? ":5678";
  takes(session, 4);
  say(io.err, `${stamp.nginx()} [INFO] server is listening on ${listen}`);
  return yield* serve(session, Number(listen.split(":").pop()), {
    answer: ({ host, from, method, path, agent }) => {
      say(io.out, `${stamp.nginx()} ${host} ${from}:41562 "${method} ${path} HTTP/1.1" 200 ${body.length + 1} "${agent}" 26.4µs`);
      return text(`${body}\n`, Number(f.get("status-code") ?? 200));
    },
  });
});

/** registry.k8s.io/e2e-test-images/agnhost: one program with many small servers for tests. */
const netexec = (session: ContainerSession, { path, from }: WebRequest): WebResponse => {
  const [where, query] = path.split("?");
  const asked = new URLSearchParams(query);
  switch (where) {
    case "/": return text(`NOW: ${new Date().toISOString().replace("T", " ").replace("Z", "000000 +0000 UTC")} m=+${((Date.now() - session.machine.booted) / 1000).toFixed(9)}`);
    case "/hostname":
    case "/hostName": return text(session.envVars.HOSTNAME);
    case "/healthz": return text("");
    case "/clientip": return text(`${from}:48210`);
    case "/echo": return text(asked.get("msg") ?? "", Number(asked.get("code")) || 200);
    case "/header": return text("");
    default: return text("404 page not found\n", 404);
  }
};
const agnhost = program("agnhost", "Small servers to test a cluster with", function* (args, session, io) {
  const [mode = "pause", ...rest] = args;
  const f = parseFlags(rest, { long: [], longValue: ["http-port", "udp-port", "port", "http-override"] });
  takes(session, 6);
  switch (mode) {
    case "netexec": {
      const port = Number(f.get("http-port") ?? 8080);
      say(io.err, `${klog("log.go:195")} Started HTTP server on port ${port}\n${klog("log.go:195")} Started UDP server on port  ${f.get("udp-port") ?? 8081}`);
      return yield* serve(session, port, {
        answer: (request) => {
          say(io.err, `${klog("log.go:195")} GET ${request.path.split("?")[0]}`);
          return netexec(session, request);
        },
      });
    }
    case "serve-hostname":
      say(io.err, `${klog("log.go:195")} Serving on port ${f.get("port") ?? 9376}.`);
      return yield* serve(session, Number(f.get("port") ?? 9376), { answer: () => text(session.envVars.HOSTNAME) });
    case "pause":
      say(io.out, "Paused");
      try {
        yield { wait: FOREVER };
      } catch (e) {
        if (!(e instanceof Interrupt)) throw e;
      }
      return 0;
    default:
      io.write([err(`Error: unknown command "${mode}" for "app"\nRun 'app --help' for usage.`), note("(of agnhost, this playground has netexec, serve-hostname and pause)")]);
      return 1;
  }
});

export const samplePrograms: Record<string, Command> = { "hello-app": helloApp, bootcamp, "http-echo": httpEcho, agnhost };
