import { Command, TerminalLine } from "@/types/types";
import { contentSize } from "@/lib/archive";
import { rawText } from "@/lib/process";
import { parseUrl } from "@/lib/web";
import { baseName, CommandFs, err, info, parseFlags } from "./util";

export const curl: Command = {
  name: "curl",
  description: "Transfer data from or to a server",
  execute: (args, session) => {
    const fs = session as CommandFs;
    const o = parseFlags(args, {
      value: "oXdHAmuwbe",
      long: ["silent", "show-error", "fail", "head", "include", "location", "remote-name", "verbose", "insecure", "compressed"],
      longValue: ["output", "request", "data", "header", "user-agent", "max-time", "user", "write-out", "connect-timeout", "json"],
    });
    if (o.unknown) return [err(`curl: option ${o.unknown}: is unknown\ncurl: try 'curl --help' for more information`)];
    if (o.operands.length === 0) return [err("curl: try 'curl --help' or 'curl --manual' for more information")];

    const lines: TerminalLine[] = [];
    const silent = o.has("s", "silent");
    // -s hides errors too, unless -S asks for them back. The number is the exit status.
    const fail = (text: string) => {
      fs.status = Number(text.match(/\((\d+)\)/)?.[1] ?? 1);
      if (!silent || o.has("S", "show-error")) lines.push(err(text));
    };
    const data = o.get("d", "data", "json");
    const head = o.has("I", "head");
    const method = o.get("X", "request")?.toUpperCase() ?? (head ? "HEAD" : data !== undefined ? "POST" : "GET");

    for (const url of o.operands) {
      const u = parseUrl(url);
      if (!u) {
        fail("curl: (3) URL rejected: No host part in the URL");
        continue;
      }
      const res = fs.request(u, method === "HEAD" ? "GET" : method, data);
      if ("error" in res) {
        fail(
          res.error === "dns"
            ? `curl: (6) Could not resolve host: ${u.host}`
            : res.error === "empty"
              ? "curl: (52) Empty reply from server"
              : res.error === "reset"
              ? "curl: (56) Recv failure: Connection reset by peer"
              : `curl: (7) Failed to connect to ${u.host} port ${u.port} after 0 ms: Couldn't connect to server`
        );
        continue;
      }
      if (o.has("f", "fail") && res.status >= 400) {
        fail(`curl: (22) The requested URL returned error: ${res.status}`);
        continue;
      }
      const headers = `HTTP/1.1 ${res.status} ${res.reason}\nContent-Type: ${res.type}\nContent-Length: ${contentSize(res.body)}\n`;
      const text = head ? `${headers}\n` : (o.has("i", "include") ? `${headers}\n` : "") + res.body;

      const file = o.get("o", "output") ?? (o.has("O", "remote-name") ? baseName(u.path) : undefined);
      if (file === "/") {
        lines.push(err("curl: Remote file name has no length!\ncurl: (23) Failed writing received data to disk/application"));
      } else if (file !== undefined) {
        if (!fs.createFile(file, text)) fail("curl: (23) Failure writing output to destination");
        else if (!silent) {
          const n = String(contentSize(text));
          lines.push(
            info("  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current\n" +
              "                                 Dload  Upload   Total   Spent    Left  Speed\n" +
              `100 ${n.padStart(5)}  100 ${n.padStart(5)}    0     0  12000      0 --:--:-- --:--:-- --:--:-- 12000`)
          );
        }
      } else if (text) lines.push(rawText(text));
      const format = o.get("w", "write-out");
      if (format) lines.push(rawText(format.replace(/%\{(http_code|response_code)\}/g, String(res.status)).replace(/\\n/g, "\n")));
    }
    return lines;
  },
};
