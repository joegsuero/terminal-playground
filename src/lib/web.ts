/**
 * The internet as curl and wget see it: a few well-known pages and a plain
 * placeholder for every other domain. Nothing leaves the browser.
 */
import { EXAMPLE_PAGE, HTTPBIN_JSON } from "./webPages";

export interface WebResponse {
  status: number;
  reason: string;
  type: string;
  body: string;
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
}

/** A program that waits for connections on a port of a (simulated) computer. */
export interface Server {
  /** Only programs on the same computer can reach it (it listens on 127.0.0.1). */
  local?: boolean;
  /** null: it does not speak HTTP (a database). */
  answer(request: WebRequest): WebResponse | null;
}

export interface ParsedUrl {
  scheme: string;
  host: string;
  port: number;
  path: string;
}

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
  200: "OK", 201: "Created", 204: "No Content", 301: "Moved Permanently", 400: "Bad Request",
  401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 418: "I'm a teapot",
  500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable",
};

export const reply = (status: number, type: string, body: string): WebResponse => ({
  status,
  reason: REASONS[status] ?? "Unknown",
  type,
  body,
});

const json = (value: unknown) => reply(200, "application/json", JSON.stringify(value, null, 2) + "\n");

const httpbin = (u: ParsedUrl, method: string, data?: string): WebResponse => {
  const path = u.path.split("?")[0];
  const args = Object.fromEntries(new URLSearchParams(u.path.split("?")[1] ?? ""));
  const url = `${u.scheme}://${u.host}${u.path}`;
  const status = path.match(/^\/status\/(\d{3})$/);
  if (status) return reply(Number(status[1]), "text/html", "");
  if (path === "/json") return reply(200, "application/json", HTTPBIN_JSON);
  if (path === "/ip") return json({ origin: "203.0.113.7" });
  if (path === "/uuid") return json({ uuid: "1f0b7c2e-5a3d-4c8e-9b61-0d2f7a4e6c95" });
  if (path === "/get" && method === "GET") return json({ args, headers: { Host: u.host }, origin: "203.0.113.7", url });
  if (path === "/post" && method === "POST") return json({ args, data: data ?? "", origin: "203.0.113.7", url });
  if (path === "/get" || path === "/post") return reply(405, "text/html", "<title>405 Method Not Allowed</title>\n");
  if (path === "/") return reply(200, "text/html", "<!DOCTYPE html>\n<html>\n<head><title>httpbin.org</title></head>\n</html>\n");
  return reply(404, "text/html", "<title>404 Not Found</title>\n<h1>Not Found</h1>\n");
};

/** A computer found on a private network. */
export interface Host {
  ip: string;
  /** What a reverse lookup of the address says. "" when nothing. */
  name: string;
}

export type WebResult = WebResponse | { error: "dns" | "refused" | "empty" | "reset" };

/** Request a URL from the simulated internet. */
export const request = (u: ParsedUrl, method = "GET", data?: string): WebResult => {
  if (u.host === "localhost" || u.host.startsWith("127.")) return { error: "refused" };
  if (!u.host.includes(".") || u.host.endsWith(".invalid")) return { error: "dns" };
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
