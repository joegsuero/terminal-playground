/**
 * A tiny shell inside a container, for `docker run -it ubuntu bash`,
 * `docker exec -it web bash` and `docker exec web ls /`. It is read-only and
 * knows a handful of commands: enough to look around and see that a container
 * is its own little Linux, not the host.
 */
import type { DockerEngine } from "@/lib/DockerEngine";
import type { DockerContainer } from "@/types/types";
import { OS_RELEASE } from "./catalog";
import { containerIp, infoForImage, shortId } from "./util";

export interface ShellReply {
  out?: string;
  err?: string;
  note?: string;
  cwd: string;
  exit?: boolean;
}

const ROOT = ["bin", "boot", "dev", "etc", "home", "lib", "media", "mnt", "opt", "proc", "root", "run", "sbin", "srv", "sys", "tmp", "usr", "var"];

const NGINX_INDEX = `<!DOCTYPE html>
<html>
<head>
<title>Welcome to nginx!</title>
</head>
<body>
<h1>Welcome to nginx!</h1>
<p>If you see this page, the nginx web server is successfully installed and
working. Further configuration is required.</p>
</body>
</html>`;

const NGINX_CONF = `user  nginx;
worker_processes  auto;

events {
    worker_connections  1024;
}

http {
    include       /etc/nginx/mime.types;
    include /etc/nginx/conf.d/*.conf;
}`;

const normalize = (path: string): string => {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return "/" + out.join("/");
};

/** The container's (read-only) file tree: directory -> entries, plus file contents. */
const fileTree = (engine: DockerEngine, c: DockerContainer) => {
  const info = infoForImage(engine, c.image, c.imageId);
  const host = shortId(c.id);
  const dirs = new Map<string, Set<string>>();
  const files = new Map<string, string>();

  const addPath = (path: string, isFile = false) => {
    const parts = normalize(path).split("/").filter(Boolean);
    let cur = "/";
    parts.forEach((p, i) => {
      if (!dirs.has(cur)) dirs.set(cur, new Set());
      dirs.get(cur)!.add(p);
      cur = cur === "/" ? `/${p}` : `${cur}/${p}`;
      if (i === parts.length - 1 && isFile) return;
      if (!dirs.has(cur)) dirs.set(cur, new Set());
    });
  };

  (info.os === "alpine" ? ROOT.filter((d) => d !== "boot") : ROOT).forEach((d) => addPath(`/${d}`));
  ["/usr/bin", "/usr/lib", "/usr/local", "/usr/sbin", "/usr/share", "/var/log", "/var/lib"].forEach((d) => addPath(d));

  const hosts = [`127.0.0.1\tlocalhost`, `${containerIp(engine, c) || "172.17.0.2"}\t${host}`];
  (c.links ?? []).forEach((l) => {
    const [name, alias] = l.split(":");
    const target = engine.containers.find((o) => o.name === name);
    hosts.push(`${(target && containerIp(engine, target)) || "172.17.0.3"}\t${alias ?? name}`);
  });

  const put = (path: string, content: string) => {
    addPath(path, true);
    files.set(path, content);
  };
  put("/etc/os-release", OS_RELEASE[info.os]);
  put("/etc/hostname", host);
  put("/etc/hosts", hosts.join("\n"));
  put("/etc/passwd", "root:x:0:0:root:/root:/bin/bash");
  put("/etc/resolv.conf", "nameserver 127.0.0.11");

  for (const [dir, entries] of Object.entries(info.files ?? {})) {
    for (const e of entries) {
      const path = `${dir}/${e}`;
      if (e.includes(".") || e === "mime.types") {
        put(path, path.endsWith("index.html") ? NGINX_INDEX : path.endsWith("nginx.conf") ? NGINX_CONF : "");
      } else addPath(path);
    }
  }
  (c.mounts ?? []).forEach((m) => addPath(m.split(":")[1] ?? m));

  return { dirs, files, info, host };
};

/** Words of a command line, honouring single and double quotes. */
export const splitWords = (line: string): string[] => {
  const words: string[] = [];
  let cur = "";
  let has = false;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      cur += line[++i];
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) words.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) words.push(cur);
  return words;
};

export const SHELL_COMMANDS = ["cat", "cd", "clear", "date", "echo", "env", "exit", "hostname", "id", "ls", "printenv", "ps", "pwd", "uname", "whoami"];

/** The prompt a shell in this container shows. */
export const containerPrompt = (engine: DockerEngine, c: DockerContainer, cwd: string) => {
  const { info, host } = fileTree(engine, c);
  return info.os === "alpine" ? `${cwd} # ` : `root@${host}:${cwd}# `;
};

export const runInContainer = (engine: DockerEngine, c: DockerContainer, line: string, cwd: string): ShellReply => {
  const words = splitWords(line.trim());
  const [cmd, ...args] = words;
  const { dirs, files, info, host } = fileTree(engine, c);
  const sh = info.os === "alpine" ? "/bin/sh" : "bash";
  const resolve = (p: string) => normalize(p.startsWith("/") ? p : `${cwd}/${p}`);
  const operands = args.filter((a) => !a.startsWith("-"));

  if (!cmd) return { cwd };

  switch (cmd) {
    case "exit":
      return { cwd, exit: true };
    case "pwd":
      return { out: cwd, cwd };
    case "cd": {
      const target = resolve(operands[0] ?? "/root");
      if (!dirs.has(target)) return { err: `${sh}: cd: ${operands[0]}: No such file or directory`, cwd };
      return { cwd: target };
    }
    case "ls": {
      const targets = operands.length ? operands : ["."];
      const out: string[] = [];
      const err: string[] = [];
      for (const t of targets) {
        const path = resolve(t);
        if (files.has(path)) out.push(t);
        else if (dirs.has(path)) {
          if (targets.length > 1) out.push(`${t}:`);
          out.push([...dirs.get(path)!].sort().join("  "));
        } else err.push(`ls: cannot access '${t}': No such file or directory`);
      }
      return { out: out.join("\n") || undefined, err: err.join("\n") || undefined, cwd };
    }
    case "cat": {
      if (!operands.length) return { err: "cat: reading from the terminal is not supported here", cwd };
      const out: string[] = [];
      const err: string[] = [];
      for (const t of operands) {
        const path = resolve(t);
        if (files.has(path)) out.push(files.get(path)!);
        else if (dirs.has(path)) err.push(`cat: ${t}: Is a directory`);
        else err.push(`cat: ${t}: No such file or directory`);
      }
      return { out: out.join("\n") || undefined, err: err.join("\n") || undefined, cwd };
    }
    case "echo":
      return { out: args.join(" "), cwd };
    case "hostname":
      return { out: host, cwd };
    case "whoami":
      return { out: "root", cwd };
    case "id":
      return { out: "uid=0(root) gid=0(root) groups=0(root)", cwd };
    case "env":
    case "printenv":
      return {
        out: ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", `HOSTNAME=${host}`, "HOME=/root", ...(c.env ?? [])].join("\n"),
        cwd,
      };
    case "uname":
      return { out: args.includes("-a") ? `Linux ${host} 6.5.0-playground #1 SMP x86_64 GNU/Linux` : "Linux", cwd };
    case "date":
      return { out: new Date().toUTCString().replace("GMT", "UTC"), cwd };
    case "ps":
      return {
        out: ["PID   USER     COMMAND", `    1 root     ${c.command ?? info.cmd}`, `   ${7 + (c.id.charCodeAt(0) % 20)} root     ps ${args.join(" ")}`.trimEnd()].join("\n"),
        cwd,
      };
    case "apt":
    case "apt-get":
    case "apk":
    case "yum":
    case "dnf":
      return { note: `(simulated: ${cmd} would install packages from the internet; this playground's containers are read-only)`, cwd };
    case "docker":
      return {
        err: info.os === "alpine" ? `${sh}: docker: not found` : `${sh}: docker: command not found`,
        note: "(you are inside the container — type exit to go back to the host, where docker lives)",
        cwd,
      };
    case "help":
      return { out: `Commands in this container: ${SHELL_COMMANDS.join(", ")}`, cwd };
    default:
      return { err: info.os === "alpine" ? `${sh}: ${cmd}: not found` : `${sh}: ${cmd}: command not found`, cwd };
  }
};
