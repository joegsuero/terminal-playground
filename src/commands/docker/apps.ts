/** node, npm, python and pip: what runs the app someone puts in an image. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO, Running } from "@/lib/process";
import { newDirectory, newFile } from "@/lib/vfs";
import { reply, Server } from "@/lib/web";
import type { Command } from "@/types/types";
import { err, lines, note, text } from "@/commands/linux/util";
import { AppPlan, planNode, planPython } from "./appSource";
import { say, serve, takes } from "./serve";

type Run = (args: string[], session: ContainerSession, io: ProcessIO) => Running<number | void>;
const program = (name: string, description: string, run: Run): Command => ({ name, description, ownHelp: true, execute: () => [], run });

const NO_ENGINE = (language: string) => `(simulated: this playground reads simple ${language} programs, it does not run them. Printing, one server and its routes work)`;

const nodeVersion = (s: ContainerSession) => s.envVars.NODE_VERSION ?? "18.19.0";
const pythonVersion = (s: ContainerSession) => s.envVars.PYTHON_VERSION ?? "3.11.2";

/** What a program asks for by itself, in MiB: `Buffer.alloc(200 * 1024 * 1024)`, `bytearray(10**8)`, or without end in a loop. */
const memoryIn = (source: string): number => {
  if (/while\s*\(?\s*(true|True|1)\s*\)?/.test(source) && /\.(push|append)\(|alloc\(|\+=/.test(source) && !/sleep|await|setTimeout/.test(source)) return Infinity;
  const sizes = [...source.matchAll(/(?:Buffer\.alloc(?:Unsafe)?|new Uint8Array|bytearray|bytes)\(([\d_\s*]+)[),]/g)].map((m) => m[1].replace(/_/g, "").split("**").reduce((n, part, i) => (i === 0 ? part.split("*").reduce((x, y) => x * Number(y), 1) : n ** Number(part)), 0));
  return sizes.reduce((n, x) => n + x, 0) / 1024 ** 2;
};

/** Print, listen and answer as the plan says. */
function* follow(plan: AppPlan, source: string, size: number, session: ContainerSession, io: ProcessIO, inUse: (port: number) => string): Running {
  takes(session, size + memoryIn(source));
  for (const line of plan.prints) say(io.out, line);
  if (plan.port === undefined) return 0;
  if (session.machine.servers.has(plan.port)) {
    say(io.err, inUse(plan.port));
    return 1;
  }
  for (const line of plan.ready) say(io.out, line);
  const server: Server = {
    local: plan.local,
    answer: ({ method, path }) => {
      const clean = path.split("?")[0];
      const route = plan.routes.find((r) => (r.method === "*" || r.method === method) && (r.path === "*" || r.path === clean));
      return route ? reply(200, route.type, route.body) : reply(404, "text/html", `<!DOCTYPE html>\n<html lang="en">\n<body>\n<pre>Cannot ${method} ${clean}</pre>\n</body>\n</html>\n`);
    },
  };
  return yield* serve(session, plan.port, server);
}

const node = program("node", "Run JavaScript", function* (args, session, io) {
  if (args[0] === "-v" || args[0] === "--version") {
    io.write(lines([`v${nodeVersion(session)}`]));
    return;
  }
  const inline = ["-e", "--eval", "-p", "--print"].includes(args[0]);
  const name = args.find((a) => !a.startsWith("-"));
  if (!inline && name === undefined) {
    // With no terminal it reads an empty program and ends. That is why
    // `docker run -d node` never stays up.
    if (session.columns !== undefined) io.write([...lines([`Welcome to Node.js v${nodeVersion(session)}.`]), note("(the interactive mode is not simulated: put your code in a file, or use node -e)")]);
    return 0;
  }
  let source = args[1] ?? "";
  if (args[0] === "-p" || args[0] === "--print") source = `console.log(${source})`;
  if (!inline) {
    const path = session.resolvePath(name!);
    const file = [path, `${path}.js`, `${path}/index.js`].map((p) => session.getFile(p)).find((f) => f?.type === "file");
    if (!file) {
      io.write([err(`node:internal/modules/cjs/loader:1080\n  throw err;\n  ^\n\nError: Cannot find module '${path}'\n    at Module._resolveFilename (node:internal/modules/cjs/loader:1077:15)\n    at node:internal/main/run_main_module:23:47 {\n  code: 'MODULE_NOT_FOUND',\n  requireStack: []\n}\n\nNode.js v${nodeVersion(session)}`)]);
      return 1;
    }
    source = file.content ?? "";
  }
  const plan = planNode(source, session.envVars);
  const missing = plan.needs.find((m) => !session.isDirectory(`node_modules/${m}`) && !session.isDirectory(`/usr/local/lib/node_modules/${m}`));
  if (missing) {
    io.write([err(`node:internal/modules/cjs/loader:1080\n  throw err;\n  ^\n\nError: Cannot find module '${missing}'\nRequire stack:\n- ${session.resolvePath(name ?? "[eval]")}\n  code: 'MODULE_NOT_FOUND'\n\nNode.js v${nodeVersion(session)}`)]);
    return 1;
  }
  if (plan.unclear || (plan.prints.length === 0 && plan.port === undefined && source.trim() !== "")) io.write([note(NO_ENGINE("JavaScript"))]);
  return yield* follow(plan, source, 38, session, io, (port) => `Error: listen EADDRINUSE: address already in use :::${port}`);
});

interface Package {
  name?: string;
  version?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const install = (session: ContainerSession, names: string[], dir = "node_modules") => {
  session.createDirectory(dir, true);
  for (const n of names) {
    session.createDirectory(`${dir}/${n}`, true);
    session.createFile(`${dir}/${n}/package.json`, `{ "name": "${n}" }\n`);
  }
};

const npm = (tool: "npm" | "yarn") =>
  program(tool, "Install packages and run the scripts of package.json", function* (args, session, io) {
    if (args[0] === "-v" || args[0] === "--version") {
      io.write(lines([tool === "npm" ? "10.2.3" : "1.22.19"]));
      return;
    }
    const [action = tool === "yarn" ? "install" : "", ...rest] = args.filter((a) => !a.startsWith("-"));
    const file = session.getFile("package.json");
    const missing = () => {
      io.write([err(tool === "npm" ? `npm ERR! code ENOENT\nnpm ERR! syscall open\nnpm ERR! path ${session.resolvePath("package.json")}\nnpm ERR! errno -2\nnpm ERR! enoent ENOENT: no such file or directory, open '${session.resolvePath("package.json")}'\nnpm ERR! enoent This is related to npm not being able to find a file.` : `error Couldn't find a package.json file in "${session.cwd}"`)]);
      return tool === "npm" ? 254 : 1;
    };
    let json: Package = {};
    try {
      json = JSON.parse(file?.content ?? "{}");
    } catch (e) {
      io.write([err(`npm ERR! code EJSONPARSE\nnpm ERR! JSON.parse Failed to parse JSON data.\nnpm ERR! JSON.parse Note: package.json must be actual JSON, not just JavaScript.`)]);
      return 1;
    }

    if (["init", "create"].includes(action)) {
      const name = session.cwd.split("/").pop() || "app";
      const created = JSON.stringify({ name, version: "1.0.0", description: "", main: "index.js", scripts: { test: 'echo "Error: no test specified" && exit 1' }, keywords: [], author: "", license: "ISC" }, null, 2);
      session.createFile("package.json", created + "\n");
      io.write(lines([`Wrote to ${session.resolvePath("package.json")}:\n\n${created}\n`]));
      return;
    }
    if (["install", "i", "ci", "add"].includes(action)) {
      const names = rest.map((n) => n.replace(/(.)@.*$/, "$1"));
      if (names.length === 0 && !file) return missing();
      if (action === "ci" && !session.pathExists("package-lock.json")) {
        io.write([err("npm ERR! code EUSAGE\nnpm ERR!\nnpm ERR! The `npm ci` command can only install with an existing package-lock.json or\nnpm ERR! npm-shrinkwrap.json with lockfileVersion >= 1. Run an install with npm@5 or\nnpm ERR! later to generate a package-lock.json file, then try again.")]);
        return 1;
      }
      const global = args.includes("-g") || args.includes("--global");
      const production = args.some((a) => /--(only=production|production|omit=dev)/.test(a));
      if (names.length > 0 && !global) {
        json.dependencies = { ...json.dependencies, ...Object.fromEntries(names.map((n) => [n, "^1.0.0"])) };
        session.createFile("package.json", JSON.stringify(json, null, 2) + "\n");
      }
      const wanted = global ? names : [...Object.keys(json.dependencies ?? {}), ...(production ? [] : Object.keys(json.devDependencies ?? {}))];
      install(session, wanted, global ? "/usr/local/lib/node_modules" : undefined);
      if (!global) session.createFile("package-lock.json", JSON.stringify({ name: json.name, lockfileVersion: 3, packages: Object.fromEntries(wanted.map((n) => [`node_modules/${n}`, {}])) }, null, 2) + "\n");
      io.write(lines([tool === "npm" ? (wanted.length === 0 ? "\nup to date, audited 1 package in 312ms\n\nfound 0 vulnerabilities" : `\nadded ${wanted.length} package${wanted.length === 1 ? "" : "s"}, and audited ${wanted.length + 1} packages in 1s\n\nfound 0 vulnerabilities`) : "success Saved lockfile.\nDone in 0.52s."]));
      return;
    }

    const script = ["run", "run-script"].includes(action) ? rest[0] : action;
    if (!script) {
      io.write(lines(["npm <command>\n\nUsage:\n\nnpm install        install all the dependencies in your project\nnpm run <foo>      run the script named <foo>\nnpm test           run this project's tests"]));
      return 1;
    }
    if (!file) return missing();
    const command = json.scripts?.[script] ?? (script === "start" && session.pathExists("server.js") ? "node server.js" : undefined);
    if (command === undefined) {
      io.write([err(["run", "run-script", "start", "test"].includes(action) || tool === "yarn" ? `npm ERR! Missing script: "${script}"\nnpm ERR!\nnpm ERR! To see a list of scripts, run:\nnpm ERR!   npm run` : `Unknown command: "${script}"\n\nTo see a list of supported npm commands, run:\n  npm help`)]);
      return 1;
    }
    if (!args.includes("--silent") && !args.includes("-s")) io.write(text(`\n> ${json.name ?? "app"}@${json.version ?? "1.0.0"} ${script}\n> ${command}\n\n`));
    return yield* io.interpreter.script(command, "sh", [], io);
  });

const npx = program("npx", "Run a program of a package", function* (args, _session, io) {
  io.write([note(`(npx would download ${args.find((a) => !a.startsWith("-")) ?? "a package"} and run it: this playground has no packages to run)`)]);
});

const SITE = (s: ContainerSession) => `/usr/local/lib/python${pythonVersion(s).split(".").slice(0, 2).join(".")}/site-packages`;

const python = program("python3", "Run Python", function* (args, session, io) {
  if (args[0] === "-V" || args[0] === "--version") {
    io.write(lines([`Python ${pythonVersion(session)}`]));
    return;
  }
  if (args[0] === "-m" && args[1] === "http.server") {
    const port = Number(args[2] ?? 8000);
    say(io.out, `Serving HTTP on 0.0.0.0 port ${port} (http://0.0.0.0:${port}/) ...`);
    const root = session.cwd;
    return yield* serve(session, port, {
      answer: ({ path, method, from }) => {
        const at = `${root === "/" ? "" : root}${path.split("?")[0]}`.replace(/(.)\/$/, "$1") || "/";
        const item = session.getFile(at);
        const file = item?.type === "directory" ? session.getFile(`${at}/index.html`) : item;
        const list = item?.type === "directory" ? session.getDirectory(at).map((f) => `<li><a href="${f.name}">${f.name}</a></li>\n`).join("") : "";
        const res = file ? reply(200, "text/html", file.content ?? "") : item ? reply(200, "text/html", `<!DOCTYPE HTML>\n<title>Directory listing for ${path}</title>\n<ul>\n${list}</ul>\n`) : reply(404, "text/html", "<h1>Error response</h1>\n<p>Error code: 404</p>\n<p>Message: File not found.</p>\n");
        say(io.err, `${from} - - "${method} ${path} HTTP/1.1" ${res.status} -`);
        return res;
      },
    });
  }
  if (args[0] === "-m" && args[1] === "pip") return yield* pip.run!(args.slice(2), session, io);
  const inline = args[0] === "-c";
  const name = args.find((a) => !a.startsWith("-"));
  if (!inline && name === undefined) {
    if (session.columns !== undefined) io.write([...lines([`Python ${pythonVersion(session)} (main) on linux`]), note("(the interactive mode is not simulated: put your code in a file, or use python3 -c)")]);
    return 0;
  }
  let source = args[1] ?? "";
  if (!inline) {
    const file = session.readForRedirect(name!);
    if ("error" in file) {
      io.write([err(`python3: can't open file '${session.resolvePath(name!)}': [Errno 2] No such file or directory`)]);
      return 2;
    }
    source = file.content;
  }
  const plan = planPython(source, session.envVars);
  const missing = plan.needs.find((m) => !session.isDirectory(`${SITE(session)}/${m}`) && !session.pathExists(`${m}.py`));
  if (missing) {
    io.write([err(`Traceback (most recent call last):\n  File "${name ?? "<string>"}", line 1, in <module>\n    import ${missing}\nModuleNotFoundError: No module named '${missing}'`)]);
    return 1;
  }
  if (plan.unclear || (plan.prints.length === 0 && plan.port === undefined && source.trim() !== "")) io.write([note(NO_ENGINE("Python"))]);
  return yield* follow(plan, source, 9, session, io, (port) => `Address already in use\nPort ${port} is in use by another program.`);
});

const pip: Command = program("pip", "Install Python packages", function* (args, session, io) {
  const [action, ...rest] = args.filter((a, i) => !a.startsWith("-") && args[i - 1] !== "-r" && args[i - 1] !== "--requirement");
  if (args[0] === "--version") {
    io.write(lines([`pip 23.2.1 from ${SITE(session)}/pip (python ${pythonVersion(session).split(".").slice(0, 2).join(".")})`]));
    return;
  }
  if (action !== "install") {
    if (action === "list" || action === "freeze") io.write(lines(session.getDirectory(SITE(session)).map((d) => `${d.name}==1.0.0`)));
    return;
  }
  const at = args.findIndex((a) => a === "-r" || a === "--requirement");
  const names = [...rest];
  if (at >= 0) {
    const file = session.readForRedirect(args[at + 1] ?? "");
    if ("error" in file) {
      io.write([err(`ERROR: Could not open requirements file: [Errno 2] No such file or directory: '${args[at + 1]}'`)]);
      return 1;
    }
    names.push(...file.content.split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean));
  }
  if (names.length === 0) {
    io.write([err('ERROR: You must give at least one requirement to install (see "pip help install")')]);
    return 1;
  }
  const clean = names.map((n) => n.split(/[=<>~![]/)[0].trim().toLowerCase());
  for (const n of clean) {
    session.vfs.mkdir(`${SITE(session)}`, true);
    session.vfs.put(`${SITE(session)}/${n.replace(/-/g, "_")}`, newDirectory("", "drwxr-xr-x", "root"));
    session.vfs.put(`${SITE(session)}/${n.replace(/-/g, "_")}/__init__.py`, newFile("", "", "root"));
  }
  if (!args.includes("-q") && !args.includes("--quiet")) io.write(lines([...names.map((n) => `Collecting ${n}`), `Installing collected packages: ${clean.join(", ")}`, `Successfully installed ${clean.map((n) => `${n}-1.0.0`).join(" ")}`]));
});

export const apps: Record<string, Command> = { node, npm: npm("npm"), yarn: npm("yarn"), npx, python3: python, python, pip, pip3: pip };
