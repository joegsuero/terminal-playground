import type { Command, TerminalLine } from "@/types/types";
import { contentSize } from "@/lib/archive";
import { BASES, encodeBase, toBytes } from "@/lib/bytes";
import { unescape } from "@/lib/format";
import { rawText } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { strftime } from "@/lib/strftime";
import { addressOf, headersOf, ParsedUrl, parseUrl, WebResult } from "@/lib/web";
import { baseName, err, info, lines, parseFlags, save } from "./util";

export const AGENT = "curl/7.88.1";
const LONG: Record<string, string> = {
  silent: "s", "show-error": "S", fail: "f", head: "I", include: "i", location: "L", "remote-name": "O", verbose: "v", insecure: "k", get: "G", "progress-bar": "#", "no-buffer": "N", version: "V",
  output: "o", request: "X", data: "d", "data-ascii": "d", header: "H", "user-agent": "A", user: "u", "write-out": "w", "max-time": "m", referer: "e", cookie: "b", "cookie-jar": "c", "upload-file": "T", form: "F",
};
const OTHERS = ["compressed", "http1.1", "http2", "ipv4", "ipv6", "fail-with-body", "create-dirs", "no-progress-meter", "location-trusted", "tlsv1.2", "tlsv1.3"];
const OTHERS_VALUE = ["data-raw", "data-binary", "data-urlencode", "json", "connect-timeout", "max-redirs", "retry", "retry-delay", "url", "oauth2-bearer", "output-dir", "resolve", "cacert"];
const REASON: Record<string, string> = { empty: "curl: (52) Empty reply from server", reset: "curl: (56) Recv failure: Connection reset by peer" };

/**
 * What was wrong with a request, with the exit status curl gives it in brackets.
 * @param patience how many seconds it waits for an answer.
 */
const trouble = (u: ParsedUrl, res: WebResult & { error: string }, patience: number) =>
  res.error === "dns" ? `curl: (6) Could not resolve host: ${u.host}`
  : res.error === "timeout" ? `curl: (28) Failed to connect to ${u.host} port ${u.port} after ${patience * 1000 + 2} ms: Couldn't connect to server`
  : REASON[res.error] ?? `curl: (7) Failed to connect to ${u.host} port ${u.port} after 0 ms: Couldn't connect to server`;

export const curl: Command = {
  name: "curl",
  description: "Transfer data from or to a server",
  execute: (args, fs: ShellSession, _history, stdin) => {
    const o = parseFlags(
      args.map((a) => {
        const [name, value] = a.replace(/^--/, "").split(/=(.*)/s);
        return a.startsWith("--") && Object.hasOwn(LONG, name) && value === undefined ? `-${LONG[name]}` : a;
      }),
      { bool: "sSfiILOvkGN#V46gqa0", value: "oXdHAuwmebcTFxrCy", long: OTHERS, longValue: OTHERS_VALUE }
    );
    const result: TerminalLine[] = [];
    const silent = o.has("s");
    // -s hides errors too, unless -S asks for them back. The number is the exit status.
    const fail = (text: string) => {
      fs.status = Number(text.match(/\((\d+)\)/)?.[1] ?? 2);
      if (!silent || o.has("S")) result.push(err(text));
    };
    const refuse = (text: string) => {
      fs.status = 2;
      return [...result, err(text)];
    };
    if (o.unknown) return refuse(`curl: option ${o.unknown.startsWith("--") ? o.unknown : `-${o.unknown}`}: is unknown\ncurl: try 'curl --help' or 'curl --manual' for more information`);
    if (o.lacks) return refuse(`curl: option ${o.lacks.startsWith("--") ? o.lacks : `-${o.lacks}`}: requires parameter\ncurl: try 'curl --help' or 'curl --manual' for more information`);
    if (o.has("V")) return lines([`curl 7.88.1 (x86_64-pc-linux-gnu) libcurl/7.88.1 OpenSSL/3.0.13`, "Protocols: file ftp http https", "Features: AsynchDNS HTTP2 HTTPS-proxy IPv6 libz SSL"]);
    const missing = (["F", "c", "x", "C"] as const).find((name) => o.has(name));
    if (missing) return refuse(`curl: the playground has no -${missing}`);
    const urls = [...o.operands, ...o.all("url")];
    if (urls.length === 0) return refuse("curl: try 'curl --help' or 'curl --manual' for more information");

    // ---- What to send ----
    const base: Record<string, string> = { "User-Agent": o.get("A") ?? AGENT, Accept: "*/*" };
    const body: string[] = [];
    for (const [name, given] of o.given) {
      const value = String(given);
      const load = (from: string): string | null => {
        if (from === "-") return stdin ?? "";
        const file = fs.readForRedirect(from);
        if (!("error" in file)) return file.content;
        result.push(err(`curl: Failed to open ${from}`));
        return null;
      };
      if (name === "d" || name === "data-binary" || name === "json") {
        const content = value.startsWith("@") ? load(value.slice(1)) : value;
        if (content === null) return refuse(`curl: option ${name === "d" ? "-d" : `--${name}`}: error encountered when reading a file\ncurl: try 'curl --help' or 'curl --manual' for more information`);
        // -d joins the lines of a file; --data-binary keeps them.
        body.push(name === "d" && value.startsWith("@") ? content.replace(/[\r\n]/g, "") : content);
      } else if (name === "data-raw") body.push(value);
      else if (name === "data-urlencode") {
        const [, key, text] = value.match(/^([^=]*=)?([^]*)$/)!;
        body.push((key && key !== "=" ? key : "") + encodeURIComponent(text).replace(/%20/g, "+"));
      } else if (name === "T") {
        const content = load(value);
        if (content === null) return refuse(`curl: Can't open '${value}'!\ncurl: try 'curl --help' or 'curl --manual' for more information`);
        body.push(content);
      }
    }
    const asJson = o.has("json");
    const sends = body.length > 0 && !o.has("G");
    const data = body.length > 0 ? body.join(asJson ? "" : "&") : undefined;
    if (sends && !o.has("T")) base["Content-Type"] = asJson ? "application/json" : "application/x-www-form-urlencoded";
    if (asJson) base.Accept = "application/json";
    if (sends) base["Content-Length"] = String(contentSize(data!));
    if (o.get("u") !== undefined) base.Authorization = `Basic ${encodeBase(BASES.base64, toBytes(o.get("u")!.includes(":") ? o.get("u")! : `${o.get("u")}:`))}`;
    if (o.get("oauth2-bearer") !== undefined) base.Authorization = `Bearer ${o.get("oauth2-bearer")}`;
    if (o.get("e") !== undefined) base.Referer = o.get("e")!;
    if (o.get("b") !== undefined) base.Cookie = o.get("b")!;
    const head = o.has("I");
    const asked = o.get("X");
    const outputs = o.all("o");

    for (const [i, given] of urls.entries()) {
      const headers = headersOf(o.all("H"), base);
      let method = asked ?? (head ? "HEAD" : o.has("T") ? "PUT" : sends ? "POST" : "GET");
      let u = parseUrl(given);
      if (!u) {
        fail("curl: (3) URL rejected: No host part in the URL");
        continue;
      }
      if (o.has("G") && data) u.path += `${u.path.includes("?") ? "&" : "?"}${data}`;
      let shown = "";
      let res: WebResult;
      let content = sends ? data : undefined;
      let redirects = 0;
      const most = Number(o.get("max-redirs") ?? 50);
      const said: string[] = [];
      let failure = "";
      for (;;) {
        const ip = /^(localhost$|127\.)/.test(u.host) ? "127.0.0.1" : fs.lookup(u.host)?.ip ?? addressOf(u.host);
        const version = u.scheme === "https" ? "HTTP/2" : "HTTP/1.1";
        const authority = [80, 443].includes(u.port) ? u.host : `${u.host}:${u.port}`;
        res = fs.request({ ...u, headers }, method === "HEAD" ? "GET" : method, content);
        if ("error" in res) {
          failure = trouble(u, res, Number(o.get("m", "connect-timeout") ?? 130));
          if (res.error === "dns") said.push(`* Could not resolve host: ${u.host}`, "* Closing connection 0");
          else said.push(`*   Trying ${ip}:${u.port}...`, ...(res.error === "refused" || res.error === "timeout" ? [`* connect to ${ip} port ${u.port} failed: Connection ${res.error === "timeout" ? "timed out" : "refused"}`, `* ${failure.replace(/^curl: \(\d+\) /, "")}`] : [`* Connected to ${u.host} (${ip}) port ${u.port} (#0)`]), "* Closing connection 0");
          break;
        }
        if (res.untrusted && !o.has("k")) {
          failure = "curl: (60) SSL certificate problem: self-signed certificate\nMore details here: https://curl.se/docs/sslcerts.html\n\ncurl failed to verify the legitimacy of the server and therefore could not\nestablish a secure connection to it. To learn more about this situation and\nhow to fix it, please visit the web page mentioned above.";
          said.push(`*   Trying ${ip}:${u.port}...`, `* Connected to ${u.host} (${ip}) port ${u.port} (#0)`, "* ALPN: offers h2,http/1.1", "* TLSv1.3 (OUT), TLS alert, unknown CA (560):", "* SSL certificate problem: self-signed certificate", "* Closing connection 0");
          break;
        }
        const size = contentSize(res.body);
        const answer: [string, string][] = [["Date", strftime("%a, %d %b %Y %H:%M:%S GMT", new Date(), true)], ["Content-Type", res.type], ["Content-Length", String(size)], ...Object.entries(res.headers ?? {})];
        const low = version === "HTTP/2";
        const answerLines = [`${version} ${res.status}${low ? " " : ` ${res.reason}`}`, ...answer.map(([k, v]) => `${low ? k.toLowerCase() : k}: ${v}`), ""];
        said.push(
          `*   Trying ${ip}:${u.port}...`, `* Connected to ${u.host} (${ip}) port ${u.port} (#0)`,
          ...(low ? ["* ALPN: offers h2,http/1.1", "* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384", "* ALPN: server accepted h2", "* Server certificate:", `*  subject: ${res.untrusted ?? `CN=${u.host}`}`, `*  SSL certificate verify ${res.untrusted ? "result: self-signed certificate (18), continuing anyway" : "ok"}.`, "* using HTTP/2"] : []),
          `> ${method} ${u.path} ${version}`, `> Host: ${headers.Host ?? authority}`, ...Object.entries(headers).filter(([k]) => k !== "Host").map(([k, v]) => `> ${low ? k.toLowerCase() : k}: ${v}`), "> ", ...answerLines.map((l) => `< ${l}`)
        );
        if (head || o.has("i")) shown += answerLines.join("\n") + "\n";
        const to = res.headers?.Location;
        const goes = o.has("L", "location-trusted") && to && res.status >= 300 && res.status < 400;
        if (!goes) break;
        if (redirects++ >= most) {
          failure = `curl: (47) Maximum (${most}) redirects followed`;
          break;
        }
        said.push(`* Connection #0 to host ${u.host} left intact`, `* Issue another request to this URL: '${to}'`);
        const next: ParsedUrl | null = /^https?:/.test(to) ? parseUrl(to) : { ...u, path: to.startsWith("/") ? to : joinUrl(u.path, to) };
        if (!next) break;
        // The password is for the first computer only.
        if (next.host !== u.host && !o.has("location-trusted")) delete headers.Authorization;
        u = next;
        // As browsers do: after these a POST goes on as a GET.
        if (res.status <= 303 && !asked && method !== "HEAD") {
          method = "GET";
          content = undefined;
          delete headers["Content-Type"];
          delete headers["Content-Length"];
        }
      }
      if (!failure && o.has("f", "fail-with-body") && "status" in res && res.status >= 400) failure = `curl: (22) The requested URL returned error: ${res.status}`;
      if (o.has("v")) result.push(info([...said, ...(failure ? [] : [`* Connection #0 to host ${u.host} left intact`])].join("\n")));
      if (!("error" in res) && (!failure || (o.has("fail-with-body") && !failure.includes("(60)")))) {
        const content = head ? shown : shown + res.body;
        const name = outputs[i] ?? (o.has("O") ? baseName(u.path.split("?")[0]) : undefined);
        const file = name === undefined || name === "-" ? undefined : o.get("output-dir") ? `${o.get("output-dir")}/${name}` : name;
        if (file === "/") {
          fail("curl: Remote file name has no length!\ncurl: (23) Failed writing received data to disk/application");
          continue;
        }
        if (file !== undefined) {
          if (o.has("create-dirs") && file.includes("/")) fs.createDirectory(file.replace(/\/[^/]*$/, ""), true);
          const problem = save(fs, file, content);
          if (problem) {
            if (!silent) result.push(info(`Warning: Failed to open the file ${file}: ${problem}`));
            fail("curl: (23) Failure writing output to destination");
          } else if (!silent) {
            const n = String(contentSize(content));
            result.push(
              info(o.has("#") ? `${"#".repeat(72)} 100.0%` : "  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current\n" +
                "                                 Dload  Upload   Total   Spent    Left  Speed\n" +
                `100 ${n.padStart(5)}  100 ${n.padStart(5)}    0     0  12000      0 --:--:-- --:--:-- --:--:-- 12000`)
            );
          }
        } else if (content) result.push(rawText(content));
      }
      const template = o.get("w");
      if (template !== undefined) {
        const answered = "error" in res || failure.includes("(60)") ? null : res;
        const url = `${u.scheme}://${u.host}${[80, 443].includes(u.port) ? "" : `:${u.port}`}${u.path}`;
        const values: Record<string, string> = {
          http_code: String(answered?.status ?? 0).padStart(3, "0"), content_type: answered?.type ?? "", size_download: String(answered && !head ? contentSize(answered.body) : 0), size_upload: String(contentSize(data ?? "")), size_header: String(contentSize(shown)),
          url_effective: url, url: given, scheme: u.scheme.toUpperCase(), method, num_redirects: String(redirects), redirect_url: answered?.headers?.Location ? new URL(answered.headers.Location, url).href : "", http_version: answered ? (u.scheme === "https" ? "2" : "1.1") : "0",
          remote_ip: answered ? (u.host === "localhost" ? "127.0.0.1" : fs.lookup(u.host)?.ip ?? addressOf(u.host)) : "", remote_port: String(answered ? u.port : 0), time_namelookup: "0.004125", time_connect: "0.021840", time_appconnect: u.scheme === "https" ? "0.058211" : "0.000000", time_pretransfer: "0.021902", time_starttransfer: "0.041377", time_redirect: "0.000000", time_total: "0.041502", speed_download: "12000", exitcode: failure.match(/\d+/)?.[0] ?? "0", errormsg: failure.replace(/^curl: \(\d+\) /, ""),
        };
        values.response_code = values.http_code;
        result.push(rawText(unescape(template.replace(/%\{(\w+)\}/g, (_, name) => values[name] ?? ""))));
        const unknown = [...template.matchAll(/%\{(\w+)\}/g)].find((m) => !(m[1] in values));
        if (unknown) result.push(info(`curl: unknown --write-out variable: '${unknown[1]}'`));
      }
      if (failure) fail(failure);
    }
    return result;
  },
};
/** A relative address, from the page it was on. */
const joinUrl = (from: string, to: string) => {
  const { pathname, search } = new URL(to, `http://x${from}`);
  return pathname + search;
};
