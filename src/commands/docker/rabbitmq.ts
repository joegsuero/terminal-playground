/** The rabbitmq image: the broker, its page of management, and the tools that ask it. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO } from "@/lib/process";
import { reply, Server, WebRequest } from "@/lib/web";
import type { Command } from "@/types/types";
import { err, note, out, parseFlags } from "@/commands/linux/util";
import { giveTo, keepJson, program, readJson } from "./databases";
import { say, serve, takes } from "./serve";

const PORT = 5672;
const PLUGINS = "/etc/rabbitmq/enabled_plugins";
const MARK = "MNESIA";

interface State {
  users: Record<string, { password: string; tags: string[] }>;
  vhosts: string[];
  permissions: { user: string; vhost: string; configure: string; write: string; read: string }[];
}

const nodeOf = (session: ContainerSession) => `rabbit@${session.envVars.HOSTNAME ?? "localhost"}`;
/** Each node has a directory of its own, so with another host name it finds nothing. */
const stateOf = (session: ContainerSession) => `/var/lib/rabbitmq/mnesia/${nodeOf(session)}/state`;
const load = (session: ContainerSession) => readJson<State>(session, stateOf(session), MARK);
const save = (session: ContainerSession, state: State) => keepJson(session, stateOf(session), MARK, state, "rabbitmq");
const pluginsOf = (session: ContainerSession): string[] => session.vfs.getItem(PLUGINS)?.content?.match(/\w+/g) ?? [];

// ---- The server ----------------------------------------------------------------------------

const MANAGEMENT = `<!DOCTYPE html>
<html>
  <head>
    <title>RabbitMQ Management</title>
  </head>
  <body>
    <div id="outer"></div>
    <div id="debug"></div>
  </body>
</html>
`;

/** The page of the management plugin, and what its API says of the node. */
const management = (session: ContainerSession): Server => ({
  answer: ({ path, method, user: who = "" }: WebRequest) => {
    const json = (status: number, value: unknown) => reply(status, "application/json", JSON.stringify(value));
    if (path === "/") return reply(200, "text/html", MANAGEMENT);
    const { users, vhosts } = load(session) ?? { users: {}, vhosts: [] };
    const [name, ...password] = who.split(":");
    const known = Object.hasOwn(users, name) && users[name].password === password.join(":") && users[name].tags.length > 0;
    if (path.startsWith("/api/") && !known) return json(401, { error: "not_authorized", reason: who ? "Login failed" : "Not_Authorized" });
    if (method === "GET") {
      switch (path.replace("/api/", "")) {
        case "overview":
          return json(200, { management_version: session.envVars.RABBITMQ_VERSION, rabbitmq_version: session.envVars.RABBITMQ_VERSION, cluster_name: nodeOf(session), object_totals: { channels: 0, connections: 0, consumers: 0, exchanges: 7, queues: 0 }, node: nodeOf(session) });
        case "whoami":
          return json(200, { name, tags: users[name].tags });
        case "users":
          return json(200, Object.entries(users).map(([n, { tags }]) => ({ name: n, tags })));
        case "vhosts":
          return json(200, vhosts.map((v) => ({ name: v })));
        case "queues":
        case "connections":
        case "channels":
          return json(200, []);
      }
    }
    return json(404, { error: "Object Not Found", reason: "Not Found" });
  },
});

const server = program("rabbitmq-server", "RabbitMQ message broker", function* (_args, session, io) {
  const version = session.envVars.RABBITMQ_VERSION ?? "3.12.10";
  const plugins = pluginsOf(session);
  const managed = plugins.includes("rabbitmq_management");
  const log = (text: string, level = "info") => say(io.out, `${new Date().toISOString().replace("T", " ").replace("Z", "000+00:00")} [${level}] <0.230.0> ${text}`);
  takes(session, 118);
  const env = session.envVars;
  const user = env.RABBITMQ_DEFAULT_USER ?? "guest";
  const vhost = env.RABBITMQ_DEFAULT_VHOST ?? "/";
  const fresh = !load(session);
  if (fresh) save(session, { users: { [user]: { password: env.RABBITMQ_DEFAULT_PASS ?? "guest", tags: ["administrator"] } }, vhosts: [vhost], permissions: [{ user, vhost, configure: ".*", write: ".*", read: ".*" }] });
  giveTo(session, "/var/lib/rabbitmq", "rabbitmq");
  log(`Starting RabbitMQ ${version} on Erlang 25.3.2.7 [jit]`);
  log("Copyright (c) 2007-2023 VMware, Inc. or its affiliates.");
  log("Licensed under the MPL 2.0. Website: https://rabbitmq.com");
  say(io.out, `
  ##  ##      RabbitMQ ${version}
  ##  ##
  ##########  Copyright (c) 2007-2023 VMware, Inc. or its affiliates.
  ######  ##
  ##########  Licensed under the MPL 2.0. Website: https://rabbitmq.com

  Erlang:      25.3.2.7 [jit]
  TLS Library: OpenSSL - OpenSSL 3.1.4 24 Oct 2023
  Release series support status: supported

  Doc guides:  https://rabbitmq.com/documentation.html
  Support:     https://rabbitmq.com/contact.html
  Tutorials:   https://rabbitmq.com/getstarted.html
  Monitoring:  https://rabbitmq.com/monitoring.html

  Logs: <stdout>

  Config file(s): /etc/rabbitmq/conf.d/10-defaults.conf

  Starting broker...`);
  log(`node           : ${nodeOf(session)}`);
  log("home dir       : /var/lib/rabbitmq");
  if (fresh) {
    log(`Adding vhost '${vhost}' (description: 'Default virtual host', tags: [])`);
    log(`Created user '${user}'`);
    log(`Successfully set user tags for user '${user}' to [administrator]`);
    log(`Successfully set permissions for '${user}' in virtual host '${vhost}' to '.*', '.*', '.*'`);
  }
  if (managed) log("Management plugin: HTTP (non-TLS) listener started on port 15672");
  log(`started TCP listener on [::]:${PORT}`);
  say(io.out, ` completed with ${managed ? 4 : 3} plugins.`);
  log(`Server startup complete; ${managed ? 4 : 3} plugins started.\n * rabbitmq_prometheus\n${managed ? " * rabbitmq_management\n" : ""} * rabbitmq_management_agent\n * rabbitmq_web_dispatch`);
  const page = management(session);
  return yield* serve(session, [PORT, 15692, ...(managed ? [15672] : [])], (port) => (port === 15672 ? page : port === PORT ? { answer: () => null } : { answer: () => reply(200, "text/plain", `rabbitmq_build_info{rabbitmq_version="${version}"} 1\nrabbitmq_queues 0\nrabbitmq_connections 0\n`) }), () => {
    log("SIGTERM received - shutting down");
    log("Successfully stopped RabbitMQ and its dependencies");
  });
});

// ---- The tools ------------------------------------------------------------------------------

/** What is asked of the node, or why it cannot be. */
const ask = (tool: string, session: ContainerSession, io: ProcessIO, args: string[]): { words: string[]; quiet: boolean; vhost: string } | null => {
  const f = parseFlags(args, { bool: "qs", value: "npt", long: ["quiet", "silent", "no-table-headers"], longValue: ["node", "vhost", "timeout", "formatter"] });
  if (f.operands.length === 0) {
    io.write([err(`Usage\n\n${tool} [--node <node>] [--timeout <timeout>] [--longnames] [--quiet] <command> [<command options>]`)]);
    return null;
  }
  if (session.machine.servers.has(PORT)) return { words: f.operands, quiet: f.has("q", "quiet", "s", "silent"), vhost: f.get("p", "vhost") ?? "/" };
  const node = nodeOf(session);
  io.write([err(`Error: unable to perform an operation on node '${node}'. Please see diagnostics information and suggestions below.\n\nMost common reasons for this are:\n\n * Target node is unreachable (e.g. due to hostname resolution, TCP connection or firewall issues)\n * CLI tool fails to authenticate with the server (e.g. due to CLI tool's Erlang cookie not matching that of the server)\n * Target node is not running`)]);
  return null;
};

const rabbitmqctl = program("rabbitmqctl", "Manage a RabbitMQ node", function* (args, session, io) {
  const q = ask("rabbitmqctl", session, io, args);
  if (!q) return session.machine.servers.has(PORT) ? 64 : 69;
  const [command, name = "", ...rest] = q.words;
  const state = load(session)!;
  const fail = (text: string, code: number) => {
    io.write([err(`Error:\n${text}`)]);
    return code;
  };
  const told = (doing: string, done = "") => {
    if (!q.quiet) io.write([out(done ? `${doing}\n${done}` : doing)]);
    return 0;
  };
  const table = (doing: string, head: string[], rows: string[][]) => {
    io.write([out([...(q.quiet ? [] : [doing]), ...(rows.length > 0 ? [head, ...rows].map((r) => r.join("\t")) : [])].join("\n"))]);
    return 0;
  };
  const missing = () => fail(`User "${name}" does not exist`, 67);
  switch (command) {
    case "status":
    case "cluster_status":
      io.write([out(`Status of node ${nodeOf(session)} ...\nRuntime\n\nOS PID: 1\nOS: Linux\nUptime (seconds): ${Math.floor((Date.now() - session.startedAt) / 1000)}\nIs under maintenance?: false\nRabbitMQ version: ${session.envVars.RABBITMQ_VERSION}\nNode name: ${nodeOf(session)}\n\nListeners\n\nInterface: [::], port: ${PORT}, protocol: amqp, purpose: AMQP 0-9-1 and AMQP 1.0`)]);
      return 0;
    case "await_startup":
      return 0;
    case "version":
      io.write([out(session.envVars.RABBITMQ_VERSION ?? "3.12.10")]);
      return 0;
    case "list_users":
      return table("Listing users ...", ["user", "tags"], Object.entries(state.users).map(([u, { tags }]) => [u, `[${tags.join(", ")}]`]));
    case "list_vhosts":
      return table("Listing vhosts ...", ["name"], state.vhosts.map((v) => [v]));
    case "list_permissions":
      return table(`Listing permissions for vhost "${q.vhost}" ...`, ["user", "configure", "write", "read"], state.permissions.filter((p) => p.vhost === q.vhost).map((p) => [p.user, p.configure, p.write, p.read]));
    case "list_queues":
    case "list_exchanges":
    case "list_bindings":
    case "list_connections":
    case "list_channels": {
      const what = command.slice(5);
      io.write([out(`${q.quiet ? "" : "Timeout: 60.0 seconds ...\n"}${/queues|exchanges|bindings/.test(what) ? `Listing ${what} for vhost ${q.vhost} ...` : `Listing ${what} ...`}`), note("(nothing here speaks AMQP to the broker, so there are none)")]);
      return 0;
    }
    case "add_user":
      if (!name || rest.length === 0) return fail("Error (argument validation): not enough arguments.", 64);
      if (Object.hasOwn(state.users, name)) return fail(`User "${name}" already exists`, 70);
      save(session, { ...state, users: { ...state.users, [name]: { password: rest[0], tags: [] } } });
      return told(`Adding user "${name}" ...`, "Done. Don't forget to grant the user permissions to some virtual hosts! See 'rabbitmqctl help set_permissions' to learn more.");
    case "delete_user": {
      if (!Object.hasOwn(state.users, name)) return missing();
      const { [name]: _, ...users } = state.users;
      save(session, { ...state, users, permissions: state.permissions.filter((p) => p.user !== name) });
      return told(`Deleting user "${name}" ...`);
    }
    case "change_password":
      if (!Object.hasOwn(state.users, name)) return missing();
      state.users[name].password = rest[0] ?? "";
      save(session, state);
      return told(`Changing password for user "${name}" ...`);
    case "authenticate_user": {
      io.write([out(`Authenticating user "${name}" ...`)]);
      if (!Object.hasOwn(state.users, name) || state.users[name].password !== rest[0]) return fail(`Error: failed to authenticate user "${name}"\nuser '${name}' - invalid credentials`, 65);
      return told("Success");
    }
    case "set_user_tags":
      if (!Object.hasOwn(state.users, name)) return missing();
      state.users[name].tags = rest;
      save(session, state);
      return told(`Setting tags for user "${name}" to [${rest.join(", ")}] ...`);
    case "set_permissions": {
      if (!Object.hasOwn(state.users, name)) return missing();
      if (!state.vhosts.includes(q.vhost)) return fail(`Virtual host '${q.vhost}' does not exist`, 65);
      const [configure = "", write = "", read = ""] = rest;
      save(session, { ...state, permissions: [...state.permissions.filter((p) => p.user !== name || p.vhost !== q.vhost), { user: name, vhost: q.vhost, configure, write, read }] });
      return told(`Setting permissions for user "${name}" in vhost "${q.vhost}" ...`);
    }
    case "add_vhost":
      if (!state.vhosts.includes(name)) save(session, { ...state, vhosts: [...state.vhosts, name] });
      return told(`Adding vhost "${name}" ...`);
    case "delete_vhost":
      if (!state.vhosts.includes(name)) return fail(`Virtual host '${name}' does not exist`, 65);
      save(session, { ...state, vhosts: state.vhosts.filter((v) => v !== name), permissions: state.permissions.filter((p) => p.vhost !== name) });
      return told(`Deleting vhost "${name}" ...`);
    default:
      io.write([err(`Command '${command}' not found.`), note("(here: status, list_users, add_user, delete_user, change_password, authenticate_user, set_user_tags, set_permissions, list_permissions, add_vhost, delete_vhost, list_vhosts and list_queues)")]);
      return 64;
  }
});

/** What health checks ask. */
const diagnostics = program("rabbitmq-diagnostics", "Ask a RabbitMQ node how it is", function* (args, session, io) {
  const q = ask("rabbitmq-diagnostics", session, io, args);
  if (!q) return session.machine.servers.has(PORT) ? 64 : 69;
  const node = nodeOf(session);
  const answers: Record<string, [ask: string, answer: string]> = {
    ping: [`Will ping ${node}. This only checks if the OS process is running and registered with epmd. Timeout: 60000 ms.`, "Ping succeeded"],
    check_running: [`Checking if RabbitMQ is running on node ${node} ...`, `RabbitMQ on node ${node} is fully booted and running`],
    check_local_alarms: [`Asking node ${node} to report any local resource alarms ...`, `Node ${node} reported no local alarms`],
    check_port_connectivity: [`Testing TCP connections to all active listeners on node ${node} ...`, "Successfully connected to ports 5672, 15692 on node " + node + "."],
    status: [`Status of node ${node} ...`, `RabbitMQ version: ${session.envVars.RABBITMQ_VERSION}\nNode name: ${node}`],
  };
  const [command] = q.words;
  if (!Object.hasOwn(answers, command)) {
    io.write([err(`Command '${command}' not found.`)]);
    return 64;
  }
  io.write([out(q.quiet ? answers[command][1] : answers[command].join("\n"))]);
  return 0;
});

const PLUGIN_NAMES = ["rabbitmq_management", "rabbitmq_prometheus", "rabbitmq_shovel", "rabbitmq_federation", "rabbitmq_mqtt", "rabbitmq_stomp", "rabbitmq_stream"];

const plugins = program("rabbitmq-plugins", "Turn plugins on and off", function* (args, session, io) {
  const f = parseFlags(args, { bool: "eEmq", long: ["offline", "online", "quiet"] });
  const [action, ...names] = f.operands;
  const on = pluginsOf(session);
  if (action === "list") {
    io.write([out(`Listing plugins with pattern ".*" ...\n Configured: E = explicitly enabled; e = implicitly enabled\n | Status: * = running on ${nodeOf(session)}\n |/\n${PLUGIN_NAMES.map((n) => `[${on.includes(n) ? "E*" : "  "}] ${n.padEnd(28)}${session.envVars.RABBITMQ_VERSION}`).join("\n")}`)]);
    return 0;
  }
  if ((action !== "enable" && action !== "disable") || names.length === 0) {
    io.write([err("Usage\n\nrabbitmq-plugins [enable|disable|list] <plugin> ...")]);
    return 64;
  }
  const unknown = names.find((n) => !PLUGIN_NAMES.includes(n));
  if (unknown) {
    io.write([err(`{:plugins_not_found, [:${unknown}]}`)]);
    return 70;
  }
  const next = action === "enable" ? [...new Set([...on, ...names])] : on.filter((n) => !names.includes(n));
  session.vfs.writeFile(PLUGINS, `[${next.join(",")}].\n`);
  const { servers } = session.machine;
  if (next.includes("rabbitmq_management") && servers.has(PORT)) servers.set(15672, management(session));
  else servers.delete(15672);
  io.write([out(`${action === "enable" ? "Enabling" : "Disabling"} plugins on node ${nodeOf(session)}:\n${names.join("\n")}\nThe following plugins have been configured:\n${next.map((n) => `  ${n}`).join("\n")}\nApplying plugin configuration to ${nodeOf(session)}...\nThe following plugins have been ${action}d:\n${names.map((n) => `  ${n}`).join("\n")}\n\nset ${next.length} plugins.`)]);
  return 0;
});

export const rabbitmqPrograms: Record<string, Command> = { "rabbitmq-server": server, rabbitmqctl, "rabbitmq-diagnostics": diagnostics, "rabbitmq-plugins": plugins };
