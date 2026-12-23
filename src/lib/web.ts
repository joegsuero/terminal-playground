/**
 * The internet as curl and wget see it: a few well-known pages and a plain
 * placeholder for every other domain. Nothing leaves the browser.
 */
import { BASES, decodeBase, encodeBase, fromBytes, toBytes } from "./bytes";
import type { Process } from "./machine";
import { EXAMPLE_PAGE, HTTPBIN_JSON } from "./webPages";

export interface WebResponse {
  status: number;
  reason: string;
  type: string;
  body: string;
  /** Any other header, like Location. */
  headers?: Record<string, string>;
  /** It came by https with a certificate nobody knows: who it says it is from. */
  untrusted?: string;
}

/** What a server gets. */
export interface WebRequest {
  method: string;
  /** "/a?b=1" */
  path: string;
  host: string;
  data?: string;
  /** Address it comes from. */
  from: string;
  agent: string;
  /** NAME:PASSWORD, when it says who asks. */
  user?: string;
}

/** A program that waits for connections on a port of a (simulated) computer. */
export interface Server {
  /** Only programs on the same computer can reach it (it listens on 127.0.0.1). */
  local?: boolean;
  /** The program that listens. */
  process?: Process;
  /** null: it does not speak HTTP (a database). */
  answer(request: WebRequest): WebResponse | null;
}

export interface ParsedUrl {
  scheme: string;
  host: string;
  port: number;
  path: string;
  /** What the client adds to its request, by the usual names of the headers. */
  headers?: Record<string, string>;
}

/** "x-token: 1" as a client is given them -> { "X-Token": "1" }, over the ones it sends anyway. "Name:" takes one away. */
export const headersOf = (given: string[], base: Record<string, string>): Record<string, string> => {
  const headers = { ...base };
  for (const h of given) {
    const [name, value] = h.split(/:\s*(.*)/s);
    const usual = name.toLowerCase().replace(/(^|-)([a-z])/g, (_, dash, c) => dash + c.toUpperCase());
    if (value) headers[usual] = value;
    else delete headers[usual];
  }
  return headers;
};

/** "example.com/a?b" -> host, port and path. null when there is no host. */
export const parseUrl = (url: string): ParsedUrl | null => {
  const m = url.match(/^(?:(https?):\/\/)?([^/:?#]+)(?::(\d+))?([/?][^#]*)?/i);
  if (!m) return null;
  const scheme = (m[1] ?? "http").toLowerCase();
  const path = m[4] ?? "/";
  return {
    scheme,
    host: m[2].toLowerCase(),
    port: m[3] ? Number(m[3]) : scheme === "https" ? 443 : 80,
    path: path.startsWith("?") ? "/" + path : path,
  };
};

const REASONS: Record<number, string> = {
  200: "OK", 201: "Created", 202: "Accepted", 204: "No Content", 301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified", 307: "Temporary Redirect", 308: "Permanent Redirect", 400: "Bad Request",
  401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 408: "Request Timeout", 409: "Conflict", 410: "Gone", 418: "I'm a teapot",
  500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable", 422: "Unprocessable Entity", 429: "Too Many Requests", 504: "Gateway Timeout",
};

export const reply = (status: number, type: string, body: string): WebResponse => ({
  status,
  reason: REASONS[status] ?? "Unknown",
  type,
  body,
});

/** 301 and its family: "go there". */
export const redirect = (status: number, location: string, page = reply(status, "text/html", "")): WebResponse => ({ ...page, headers: { Location: location } });

const json = (value: unknown) => reply(200, "application/json", JSON.stringify(value, null, 2) + "\n");

const ORIGIN = "203.0.113.7";
const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** httpbin.org: a site that answers with what it was asked, to try a client with. */
const httpbin = (u: ParsedUrl, method: string, data?: string): WebResponse => {
  const [path, query] = u.path.split(/\?(.*)/s);
  const args = Object.fromEntries(new URLSearchParams(query ?? ""));
  const url = `${u.scheme}://${u.host}${u.path}`;
  const headers = Object.fromEntries(Object.entries({ ...u.headers, Host: u.host }).sort(([a], [b]) => (a < b ? -1 : 1)));
  const [, first, second, third] = path.split("/");
  const refused = (challenge: string): WebResponse => ({ ...reply(401, "text/html", ""), headers: { "WWW-Authenticate": challenge } });
  /** What came in the body, as the page shows it. */
  const sent = () => {
    const type = headers["Content-Type"] ?? "";
    const form = type.includes("form-urlencoded");
    return { data: form ? "" : data ?? "", files: {}, form: form ? Object.fromEntries(new URLSearchParams(data ?? "")) : {} };
  };
  switch (first) {
    case "": return reply(200, "text/html", "<!DOCTYPE html>\n<html>\n<head><title>httpbin.org</title></head>\n</html>\n");
    case "status": return /^\d{3}$/.test(second ?? "") ? reply(Number(second), "text/html", Number(second) === 418 ? "\n    -=[ teapot ]=-\n" : "") : reply(400, "text/plain", "Invalid status code\n");
    case "json": return reply(200, "application/json", HTTPBIN_JSON);
    case "html": return reply(200, "text/html", "<!DOCTYPE html>\n<html>\n  <body>\n    <h1>Herman Melville - Moby-Dick</h1>\n  </body>\n</html>\n");
    case "robots.txt": return reply(200, "text/plain", "User-agent: *\nDisallow: /deny\n");
    case "ip": return json({ origin: ORIGIN });
    case "uuid": return json({ uuid: "1f0b7c2e-5a3d-4c8e-9b61-0d2f7a4e6c95" });
    case "headers": return json({ headers });
    case "user-agent": return json({ "user-agent": headers["User-Agent"] ?? null });
    case "cookies": return json({ cookies: Object.fromEntries((headers.Cookie ?? "").split(/;\s*/).filter(Boolean).map((c) => c.split(/=(.*)/s).slice(0, 2))) });
    case "redirect":
    case "relative-redirect":
    case "absolute-redirect": return redirect(302, Number(second) > 1 ? `/relative-redirect/${Number(second) - 1}` : "/get");
    case "redirect-to": return redirect(Number(args.status_code) || 302, args.url ?? "/get");
    case "bearer": {
      const token = headers.Authorization?.match(/^Bearer (.+)$/)?.[1];
      return token ? json({ authenticated: true, token }) : refused("Bearer");
    }
    case "basic-auth": return headers.Authorization === `Basic ${encodeBase(BASES.base64, toBytes(`${second}:${third}`))}` ? json({ authenticated: true, user: second }) : refused('Basic realm="Fake Realm"');
    case "get":
    case "delay":
      if (first === "get" && method !== "GET") break;
      return json({ args, headers, origin: ORIGIN, url });
    case "post":
    case "put":
    case "patch":
    case "delete":
      if (method !== first.toUpperCase()) break;
      return json({ args, ...sent(), headers, json: parsedJson(data ?? ""), origin: ORIGIN, url });
    case "anything": return json({ args, ...sent(), headers, json: parsedJson(data ?? ""), method, origin: ORIGIN, url });
    default: return reply(404, "text/html", "<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 3.2 Final//EN\">\n<title>404 Not Found</title>\n<h1>Not Found</h1>\n<p>The requested URL was not found on the server.  If you entered the URL manually please check your spelling and try again.</p>\n");
  }
  return reply(405, "text/html", "<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 3.2 Final//EN\">\n<title>405 Method Not Allowed</title>\n<h1>Method Not Allowed</h1>\n<p>The method is not allowed for the requested URL.</p>\n");
};

/** A computer found on a private network. */
export interface Host {
  ip: string;
  /** What a reverse lookup of the address says. "" when nothing. */
  name: string;
  /** The whole name, when what was asked for is a short form of it. */
  full?: string;
  /** Every address, when it has several. */
  all?: string[];
}

export type WebResult = WebResponse | { error: "dns" | "refused" | "empty" | "reset" | "timeout" };

/** The names a computer has for itself. */
export const LOCAL = /^(localhost|ip6-localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0)$/;

/**
 * @param server "asleep" when its container is paused: it takes the connection and says nothing.
 * @param from address the request comes from. 127.0.0.1 is the same computer.
 */
export const askServer = (server: Server | "asleep" | undefined, url: ParsedUrl, method: string, data: string | undefined, from: string): WebResult => {
  if (server === "asleep") return { error: "timeout" };
  if (!server || (server.local && from !== "127.0.0.1")) return { error: "refused" };
  const host = url.headers?.Host ?? (url.port === 80 ? url.host : `${url.host}:${url.port}`);
  const login = url.headers?.Authorization?.match(/^Basic (.+)$/)?.[1];
  const user = login && fromBytes(decodeBase(BASES.base64, login).bytes);
  return server.answer({ method, path: url.path, host, data, from, agent: url.headers?.["User-Agent"] ?? "curl/7.88.1", user }) ?? { error: "empty" };
};

/** Endings of names that exist, besides the ones of countries. */
const TOP = /\.(com|org|net|edu|gov|mil|int|info|biz|io|dev|app|ai|co|sh|cloud|xyz|tech|site|online|blog|page|test|example|[a-z]{2})$/;
/** Whether a name can be one of the internet: `web.default` is not. */
export const isPublicName = (host: string) => TOP.test(host.toLowerCase());

/** Request a URL from the simulated internet. */
export const request = (u: ParsedUrl, method = "GET", data?: string): WebResult => {
  if (u.host === "localhost" || u.host.startsWith("127.")) return { error: "refused" };
  if (!/^\d+(\.\d+){3}$/.test(u.host) && !isPublicName(u.host)) return { error: "dns" };
  if (u.host === "httpbin.org") return httpbin(u, method, data);
  if (/^(www\.)?example\.(com|org|net)$/.test(u.host)) {
    return u.path === "/" || u.path === "/index.html" ? reply(200, "text/html", EXAMPLE_PAGE) : reply(404, "text/html", EXAMPLE_PAGE);
  }
  const title = u.path === "/" ? u.host : `${u.host}${u.path}`;
  return reply(200, "text/html", `<!DOCTYPE html>\n<html>\n<head><title>${title}</title></head>\n<body>\n<p>Placeholder page for ${title}: this playground has no internet access.</p>\n</body>\n</html>\n`);
};

/** The address a host resolves to in wget's progress lines. */
export const addressOf = (host: string): string => {
  if (/^\d+(\.\d+){3}$/.test(host)) return host;
  let h = 7;
  for (const c of host) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `93.184.${h % 256}.${1 + ((h >>> 8) % 254)}`;
};
