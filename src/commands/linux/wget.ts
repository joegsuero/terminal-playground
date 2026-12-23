import { Command, TerminalLine } from "@/types/types";
import { contentSize } from "@/lib/archive";
import { rawText } from "@/lib/process";
import { addressOf, parseUrl, WebResponse } from "@/lib/web";
import { baseName, CommandFs, err, info, joinPath, parseFlags } from "./util";

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** -nc, -nv and -nd are options of two letters. */
const joined = (args: string[]) => args.flatMap((a) => ({ "-nc": ["--no-clobber"], "-nv": ["--no-verbose"], "-nd": [] })[a] ?? [a]);

export const wget: Command = {
  name: "wget",
  description: "Download files",
  execute: (args, session) => {
    const fs = session as CommandFs;
    // -qO- is how people write "-q -O -".
    const o = parseFlags(joined(args), { bool: "qvcSNi46nx", value: "OPTtUew", long: ["quiet", "verbose", "no-verbose", "no-clobber", "continue", "server-response", "spider", "no-check-certificate", "show-progress"], longValue: ["output-document", "directory-prefix", "header", "user-agent", "post-data", "timeout", "tries", "method", "body-data", "user", "password", "input-file"] });
    if (o.unknown) {
      fs.status = 2;
      return [err(`wget: ${o.unknown.startsWith("--") ? `unrecognized option '${o.unknown}'` : `invalid option -- '${o.unknown}'`}\nUsage: wget [OPTION]... [URL]...\n\nTry \`wget --help' for more options.`)];
    }
    if (o.operands.length === 0) return [err("wget: missing URL\nUsage: wget [OPTION]... [URL]...\n\nTry `wget --help' for more options.")];

    const quiet = o.has("q", "quiet");
    const brief = o.has("no-verbose");
    const data = o.get("post-data", "body-data");
    const headers: Record<string, string> = {
      "User-Agent": o.get("U", "user-agent") ?? "Wget/1.21.3", Accept: "*/*", "Accept-Encoding": "identity", Connection: "Keep-Alive",
      ...(data !== undefined && { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": String(contentSize(data)) }),
      ...Object.fromEntries(o.all("header").map((h) => h.split(/:\s*(.*)/s).slice(0, 2))),
    };
    const failed = (code: number, message: string) => {
      fs.status = code;
      lines.push(err(message));
    };
    const lines: TerminalLine[] = [];
    // wget reports on stderr, so a pipe only gets the page itself.
    const say = (text: string) => {
      if (!quiet && !brief) lines.push(info(text));
    };

    /** A redirect adds the next address, and the file keeps the first name. */
    const queue = o.operands.map((raw) => ({ raw, first: raw, hops: 0 }));
    for (const { raw, first, hops } of queue) {
      const u = parseUrl(raw);
      if (!u) {
        failed(1, `${raw}: Invalid host name.`);
        continue;
      }
      const url = `${u.scheme}://${u.host}${[80, 443].includes(u.port) ? "" : `:${u.port}`}${u.path}`;
      const request = { ...u, headers };
      const method = o.get("method") ?? (data === undefined ? "GET" : "POST");
      let res = fs.request(request, method, data);
      if ("error" in res && res.error === "dns") {
        failed(4, quiet ? "" : `--${stamp()}--  ${url}\nResolving ${u.host} (${u.host})... failed: Name or service not known.\nwget: unable to resolve host address '${u.host}'`);
        continue;
      }
      const ip = u.host === "localhost" ? "127.0.0.1" : fs.lookup(u.host)?.ip ?? addressOf(u.host);
      const intro = `--${stamp()}--  ${url}\nResolving ${u.host} (${u.host})... ${ip}\nConnecting to ${u.host} (${u.host})|${ip}|:${u.port}... `;
      if ("error" in res) {
        failed(4, quiet ? "" : (res.error === "empty" || res.error === "reset" ? `${intro}connected.\nHTTP request sent, awaiting response... ${res.error === "empty" ? "No data received." : "Read error (Connection reset by peer) in headers."}` : `${intro}failed: Connection ${res.error === "timeout" ? "timed out" : "refused"}.${res.error === "timeout" ? "\nRetrying." : ""}`));
        continue;
      }
      say(`${intro}connected.`);
      if (res.untrusted && !o.has("no-check-certificate")) {
        failed(5, `ERROR: cannot verify ${u.host}'s certificate, issued by '${res.untrusted}':\n  Self-signed certificate encountered.\nTo connect to ${u.host} insecurely, use \`--no-check-certificate'.`);
        continue;
      }
      const answer = (r: WebResponse) => `HTTP request sent, awaiting response... ${o.has("S", "server-response") ? `\n  HTTP/1.1 ${r.status} ${r.reason}\n  Content-Type: ${r.type}\n  Content-Length: ${contentSize(r.body)}${Object.entries(r.headers ?? {}).map(([k, v]) => `\n  ${k}: ${v}`).join("")}` : `${r.status} ${r.reason}`}`;
      say(answer(res));
      let last = u.path;
      for (let n = 0; n < 20 && !("error" in res) && res.status >= 300 && res.status < 400 && res.headers?.Location; n++) {
        const next = new URL(res.headers.Location, `${u.scheme}://${u.host}:${u.port}${last}`);
        say(`Location: ${res.headers.Location} [following]\n--${stamp()}--  ${next.href}\nReusing existing connection to ${u.host}:${u.port}.`);
        const to = parseUrl(next.href)!;
        last = to.path;
        res = fs.request({ ...to, headers }, "GET");
        if (!("error" in res)) say(answer(res));
      }
      if ("error" in res) {
        failed(4, quiet ? "" : "failed.");
        continue;
      }
      if (o.has("spider")) {
        if (res.status >= 400) failed(8, quiet ? "" : "Remote file does not exist -- broken link!!!\n");
        else say(`Length: ${contentSize(res.body)} [${res.type}]\nRemote file exists.\n`);
        continue;
      }
      if (res.status >= 400) {
        failed(8, quiet ? "" : `${stamp()} ERROR ${res.status}: ${res.reason}.`);
        continue;
      }

      const target = o.get("O", "output-document");
      if (target === "-") {
        lines.push(rawText(res.body));
        continue;
      }
      const dir = o.get("P", "directory-prefix");
      if (dir) fs.createDirectory(dir, true);
      const wanted = baseName((parseUrl(first) ?? u).path.split("?")[0]);
      let file = target ?? (wanted === "/" ? "index.html" : wanted);
      if (dir) file = joinPath(dir, file);
      // A second download does not overwrite the first: index.html.1, .2, ...
      if (!target && o.has("no-clobber") && fs.pathExists(file)) {
        say(`File '${file}' already there; not retrieving.\n`);
        continue;
      }
      if (!target && !o.has("c", "continue")) for (let n = 1, base = file; fs.pathExists(file); n++) file = `${base}.${n}`;

      if (!fs.createFile(file, res.body)) {
        lines.push(err(`${file}: ${fs.problem}\n\nCannot write to '${file}' (Success).`));
        continue;
      }
      const size = contentSize(res.body);
      if (brief && !quiet) lines.push(info(`${stamp()} URL:${url} [${size}/${size}] -> "${file}" [1]`));
      say(
        `Length: ${size} [${res.type}]\nSaving to: '${file}'\n\n${file.padEnd(20)}100%[===================>] ${String(size).padStart(7)}  --.-KB/s    in 0s\n\n` +
          `${stamp()} (12.3 MB/s) - '${file}' saved [${size}/${size}]`
      );
    }
    // An error with -q is only an exit status.
    return lines.filter((l) => l.content !== "" || l.raw);
  },
};
