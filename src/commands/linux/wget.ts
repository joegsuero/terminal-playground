import { Command, TerminalLine } from "@/types/types";
import { contentSize } from "@/lib/archive";
import { rawText } from "@/lib/process";
import { addressOf, parseUrl } from "@/lib/web";
import { baseName, CommandFs, err, info, joinPath, parseFlags } from "./util";

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

export const wget: Command = {
  name: "wget",
  description: "Download files",
  execute: (args, session) => {
    const fs = session as CommandFs;
    // -qO- is how people write "-q -O -".
    const o = parseFlags(args, { value: "OPTt", long: ["quiet", "spider", "no-check-certificate"], longValue: ["output-document", "directory-prefix"] });
    if (o.operands.length === 0) return [err("wget: missing URL\nUsage: wget [OPTION]... [URL]...\n\nTry `wget --help' for more options.")];

    const quiet = o.has("q", "quiet");
    const lines: TerminalLine[] = [];
    // wget reports on stderr, so a pipe only gets the page itself.
    const say = (text: string) => {
      if (!quiet) lines.push(info(text));
    };

    for (const raw of o.operands) {
      const u = parseUrl(raw);
      if (!u) {
        lines.push(err(`${raw}: Invalid host name.`));
        continue;
      }
      const url = `${u.scheme}://${u.host}${[80, 443].includes(u.port) ? "" : `:${u.port}`}${u.path}`;
      const res = fs.request(u);
      if ("error" in res && res.error === "dns") {
        lines.push(err(`--${stamp()}--  ${url}\nResolving ${u.host} (${u.host})... failed: Name or service not known.\nwget: unable to resolve host address '${u.host}'`));
        continue;
      }
      const ip = u.host === "localhost" ? "127.0.0.1" : fs.lookup(u.host)?.ip ?? addressOf(u.host);
      const intro = `--${stamp()}--  ${url}\nResolving ${u.host} (${u.host})... ${ip}\nConnecting to ${u.host} (${u.host})|${ip}|:${u.port}... `;
      if ("error" in res) {
        lines.push(err(res.error === "empty" || res.error === "reset" ? `${intro}connected.\nHTTP request sent, awaiting response... ${res.error === "empty" ? "No data received." : "Read error (Connection reset by peer) in headers."}` : `${intro}failed: Connection refused.`));
        continue;
      }
      say(`${intro}connected.\nHTTP request sent, awaiting response... ${res.status} ${res.reason}`);
      if (res.status >= 400) {
        lines.push(err(`${stamp()} ERROR ${res.status}: ${res.reason}.`));
        continue;
      }

      const target = o.get("O", "output-document");
      if (target === "-") {
        lines.push(rawText(res.body));
        continue;
      }
      const dir = o.get("P", "directory-prefix");
      if (dir) fs.createDirectory(dir, true);
      const wanted = baseName(u.path.split("?")[0]);
      let file = target ?? (wanted === "/" ? "index.html" : wanted);
      if (dir) file = joinPath(dir, file);
      // A second download does not overwrite the first: index.html.1, .2, ...
      if (!target) for (let n = 1, base = file; fs.pathExists(file); n++) file = `${base}.${n}`;

      if (!fs.createFile(file, res.body)) {
        lines.push(err(`${file}: ${fs.problem}\n\nCannot write to '${file}' (Success).`));
        continue;
      }
      const size = contentSize(res.body);
      say(
        `Length: ${size} [${res.type}]\nSaving to: '${file}'\n\n${file.padEnd(20)}100%[===================>] ${String(size).padStart(7)}  --.-KB/s    in 0s\n\n` +
          `${stamp()} (12.3 MB/s) - '${file}' saved [${size}/${size}]`
      );
    }
    return lines;
  },
};
