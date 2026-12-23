/** Where images come from and go to: the simulated Docker Hub, and a registry of your own in a container. */
import type { DockerEngine } from "@/lib/DockerEngine";
import type { PackedImage } from "@/lib/imageArchive";
import { newFile, VirtualFileSystem } from "@/lib/vfs";
import { reply, WebResponse } from "@/lib/web";
import type { ContainerSession } from "@/lib/ContainerSession";
import { info, note, out } from "@/commands/linux/util";
import { imageSpec, onDockerHub, tagExists } from "./catalog";
import { filesOf } from "./files";
import { DockerCommandFunction, DockerError, fail, parseRef, readOptions, stableId } from "./util";

export const HUB = "https://index.docker.io/v1/";

/** "localhost:5000/team/app" -> the registry and the name there. Without a registry it is Docker Hub. */
export const splitName = (repository: string): { domain?: string; path: string } => {
  const [first, ...rest] = repository.split("/");
  if (rest.length === 0 || !/[.:]|^localhost$/.test(first) || first === "docker.io") return { path: repository.replace(/^docker\.io\//, "") };
  return { domain: first, path: rest.join("/") };
};

const hubPath = (repository: string) => (repository.includes("/") ? repository : `library/${repository}`);
/** "docker.io/library/nginx", "localhost:5000/app". */
export const fullName = (repository: string): string => {
  const { domain, path } = splitName(repository);
  return domain ? `${domain}/${path}` : `docker.io/${hubPath(path)}`;
};
export const digestOf = (repository: string, tag: string, id = ""): string => `sha256:${stableId(`${repository}:${tag}/digest${id}`)}`;

// ---- A registry in a container -----------------------------------------------------------

const ROOT = "/var/lib/registry/docker/registry/v2";
const linkOf = (path: string, tag: string) => `${ROOT}/repositories/${path}/_manifests/tags/${tag}/current/link`;
const blobOf = (digest: string) => `${ROOT}/blobs/sha256/${digest.slice(7, 9)}/${digest.slice(7)}/data`;

/** The files of the registry that answers at this address, or null. */
const registryAt = (engine: DockerEngine, domain: string): VirtualFileSystem | null => {
  const [host, port = "443"] = domain.split(":");
  if (!/^(localhost|127\.\d+\.\d+\.\d+)$/.test(host)) return null;
  const c = engine.containers.find((x) => x.status === "running" && !x.paused && x.ports.some((p) => p.split(":")[0] === port && engine.processes.get(x.id)?.session.machine.servers.has(Number(p.split(":")[1]))));
  const fs = c && filesOf(engine, c);
  return fs?.getItem("/etc/docker/registry/config.yml") ? fs : null;
};

const repositoriesIn = (fs: Pick<VirtualFileSystem, "list">, dir = ""): string[] =>
  fs.list(`${ROOT}/repositories${dir && `/${dir}`}`).flatMap((i) => (i.name === "_manifests" ? [dir] : i.type === "directory" ? repositoriesIn(fs, dir ? `${dir}/${i.name}` : i.name) : []));

/** What the registry answers to curl. */
export const registryAnswer = (session: ContainerSession, path: string): WebResponse => {
  const json = (status: number, body: unknown) => reply(status, "application/json", `${JSON.stringify(body)}\n`);
  const clean = path.split("?")[0];
  if (clean === "/") return reply(200, "text/plain", "");
  if (/^\/v2\/?$/.test(clean)) return json(200, {});
  if (clean === "/v2/_catalog") return json(200, { repositories: repositoriesIn(session.vfs).sort() });
  const name = clean.match(/^\/v2\/(.+)\/tags\/list$/)?.[1];
  if (name === undefined) return reply(404, "text/plain", "404 page not found\n");
  const tags = session.vfs.list(`${ROOT}/repositories/${name}/_manifests/tags`).map((i) => i.name).sort();
  return tags.length > 0 ? json(200, { name, tags }) : json(404, { errors: [{ code: "NAME_UNKNOWN", message: "repository name not known to registry", detail: { name } }] });
};

const unreachable = (domain: string): never => {
  const [host, port = "443"] = domain.split(":");
  if (/^(localhost|127\.)/.test(host)) return fail(`Error response from daemon: Get "http://${domain}/v2/": dial tcp 127.0.0.1:${port}: connect: connection refused`);
  return fail(`Error response from daemon: Get "https://${domain}/v2/": dial tcp: lookup ${host} on 127.0.0.53:53: no such host`, "(this playground has a simulated Docker Hub, and any registry you run yourself: docker run -d -p 5000:5000 registry)");
};

// ---- Asking for an image -------------------------------------------------------------------

export type Found = { kind: "catalog" } | { kind: "pushed"; image: PackedImage; digest: string };

/** Well-known images this playground does not have. */
const REAL = /^((phpmyadmin|grafana|prom|bitnami|dpage|portainer|minio|hashicorp|confluentinc|jenkins|gitlab|nginxinc|traefik|keycloak|jaegertracing|localstack|mailhog|axllent|mysql|selenium|cypress|timescale|percona|apache)\/[\w.-]+|phpmyadmin|joomla|drupal|redmine|matomo|neo4j|solr|zookeeper|kong|telegraf|chronograf|kibana|logstash|tomcat|maven|gradle|composer|elixir|erlang|haskell|julia|swift|swipl|r-base|docker|archlinux|oraclelinux|photon|clojure|groovy|pypy|varnish|flink|storm|spark|mongo-express|odoo|mediawiki|eclipse-mosquitto|rethinkdb|arangodb|crate|percona|jetty|tomee|websphere-liberty)$/;

/** Look for an image where its name says it is. Throws what the daemon says when it is not there. */
export const findRemote = (engine: DockerEngine, ref: string): Found => {
  const { repository, tag } = parseRef(ref);
  const { domain, path } = splitName(repository);
  const unknown = () => fail(`Error response from daemon: manifest for ${ref} not found: manifest unknown: manifest unknown`);
  if (domain) {
    const fs = registryAt(engine, domain) ?? unreachable(domain);
    const digest = fs.getItem(linkOf(path, tag))?.content ?? unknown();
    return { kind: "pushed", digest, image: JSON.parse(fs.getItem(blobOf(digest))?.content ?? "null") ?? unknown() };
  }
  const pushed = engine.hub.find((i) => i.repository === path && i.tag === tag);
  if (pushed) return { kind: "pushed", image: pushed, digest: digestOf(path, tag, pushed.id) };
  if (engine.hub.some((i) => i.repository === path)) return unknown();
  if (!onDockerHub(repository)) fail(`Error response from daemon: pull access denied for ${repository}, repository does not exist or may require 'docker login': denied: requested access to the resource is denied`, REAL.test(path) ? "(that image exists, but not in the simulated Docker Hub of this playground: docker search shows what there is)" : undefined);
  if (!tagExists(repository, tag)) unknown();
  return { kind: "catalog" };
};

/** Send an image to the place its name says. Returns its digest. */
export const upload = (engine: DockerEngine, image: PackedImage): { digest: string; mine: boolean } => {
  const { domain, path } = splitName(image.repository);
  const digest = digestOf(path, image.tag, image.id);
  if (domain) {
    const fs = registryAt(engine, domain) ?? unreachable(domain);
    const file = (at: string, content: string) => fs.put(at, newFile("", content, "root"));
    file(blobOf(digest), JSON.stringify(image));
    file(linkOf(path, image.tag), digest);
    return { digest, mine: true };
  }
  const user = engine.logins[HUB];
  if (!user || path.split("/")[0] !== user) throw new DockerError("denied: requested access to the resource is denied", user ? `(you are logged in as ${user}: the image has to be named ${user}/NAME)` : "(log in first with docker login, and name the image YOUR-USER/NAME)");
  engine.hub = [...engine.hub.filter((i) => !(i.repository === path && i.tag === image.tag)), { ...image, repository: path }];
  return { digest, mine: false };
};

// ---- login / logout --------------------------------------------------------------------------

const CONFIG = "/home/user/.docker/config.json";
/** The file the real one writes, with who has logged in and nothing else. */
const saveLogins = (engine: DockerEngine) => {
  if (!engine.host.exists("/home/user/.docker")) engine.host.mkdir("/home/user/.docker", true);
  engine.host.writeFile(CONFIG, `${JSON.stringify({ auths: Object.fromEntries(Object.keys(engine.logins).map((s) => [s, {}])) }, null, "\t")}\n`);
};

const BANNER = `Log in with your Docker ID or email address to push and pull images from Docker Hub. If you don't have a Docker ID, head over to https://hub.docker.com/ to create one.
You can log in with your password or a Personal Access Token (PAT). Using a limited-scope PAT grants better security and is required for organizations using SSO. Learn more at https://docs.docker.com/go/access-tokens/
`;

export const login: DockerCommandFunction = function* (args, engine, { io }) {
  const o = readOptions("login", args);
  if (o.positional.length > 1) fail(`"docker login" requires at most 1 argument.\nSee 'docker login --help'.\n\nUsage:  docker login [OPTIONS] [SERVER]`);
  const [given] = o.positional;
  const server = !given || /^(https?:\/\/)?(index\.)?docker\.io/.test(given) ? HUB : given.replace(/^https?:\/\//, "").replace(/\/$/, "");
  let user = o.get("-u", "--username");
  const typed = o.get("-p", "--password");
  if (typed !== undefined) {
    if (o.has("--password-stdin")) fail("--password and --password-stdin are mutually exclusive");
    io.write([info("WARNING! Using --password via the CLI is insecure. Use --password-stdin.")]);
  }
  // Only whether there is a password matters: it is never looked at, nor kept.
  let password = typed !== undefined;
  if (o.has("--password-stdin")) {
    if (user === undefined) fail("Must provide --username with --password-stdin");
    password = !!io.in?.rest().trim();
  } else if (user === undefined || !password) {
    if (io.in || !io.interpreter.isLive(io, true)) fail("Error: Cannot perform an interactive login from a non TTY device");
    if (server === HUB && user === undefined) io.write([out(BANNER)]);
    if (user === undefined) user = ((yield { ask: { prompt: "Username: " } }) ?? "").trim();
    if (!user) fail("Error: username is required");
    if (!password) password = !!(yield { ask: { prompt: "Password: ", secret: true } });
  }
  if (!password) fail("Error: password is required");
  if (server !== HUB && !registryAt(engine, server)) unreachable(server);
  if (!/^[\w.@+-]+$/.test(user!)) fail(`Error response from daemon: Get "https://registry-1.docker.io/v2/": unauthorized: incorrect username or password`);
  engine.logins = { ...engine.logins, [server]: user! };
  saveLogins(engine);
  io.write([out("Login Succeeded"), note(`(simulated: any user and password work, nothing left your browser and the password was not kept${typed !== undefined ? ", except in the history of the shell, which is why -p is a bad idea" : ""})`)]);
  return 0;
};

export const logout: DockerCommandFunction = (args, engine) => {
  const o = readOptions("logout", args);
  const [given] = o.positional;
  const server = !given || /^(https?:\/\/)?(index\.)?docker\.io/.test(given) ? HUB : given;
  const { [server]: known, ...rest } = engine.logins;
  engine.logins = rest;
  if (known) saveLogins(engine);
  return known ? `Removing login credentials for ${server}` : `Not logged in to ${server}`;
};

// ---- manifest inspect --------------------------------------------------------------------------

const PLATFORMS: [string, string?][] = [["amd64"], ["arm", "v7"], ["arm64", "v8"], ["386"], ["ppc64le"], ["s390x"]];

export const manifestInspect: DockerCommandFunction = (args, engine) => {
  const o = readOptions("manifest inspect", args);
  if (o.positional.length === 0) fail(`"docker manifest inspect" requires at least 1 and at most 2 arguments.\nSee 'docker manifest inspect --help'.\n\nUsage:  docker manifest inspect [OPTIONS] [MANIFEST_LIST] MANIFEST\n\nDisplay an image manifest, or manifest list`);
  const ref = o.positional[o.positional.length - 1];
  const { repository, tag } = parseRef(ref);
  let found: Found;
  try {
    found = findRemote(engine, `${repository}:${tag}`);
  } catch (e) {
    if (!(e instanceof DockerError) || !/denied|not found/.test(e.message)) throw e;
    return { err: /denied/.test(e.message) ? "errors:\ndenied: requested access to the resource is denied\nunauthorized: authentication required\n" : `no such manifest: ${fullName(repository)}:${tag}` };
  }
  const digest = (part: string) => `sha256:${stableId(`${ref}/${part}`)}`;
  if (found.kind === "pushed") {
    return JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json", config: { mediaType: "application/vnd.oci.image.config.v1+json", size: 1470, digest: found.image.id }, layers: [{ mediaType: "application/vnd.oci.image.layer.v1.tar+gzip", size: 3_401_613, digest: digest("layer") }] }, null, "\t");
  }
  const small = imageSpec(repository, tag)!.name === "hello-world";
  return JSON.stringify(
    {
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.index.v1+json",
      manifests: PLATFORMS.map(([architecture, variant]) => ({ mediaType: "application/vnd.oci.image.manifest.v1+json", size: small ? 1035 : 2295, digest: digest(architecture), platform: { architecture, os: "linux", ...(variant && { variant }) } })),
    },
    null,
    3
  );
};

/** Whether an image has a platform: "linux/arm64/v8" -> "linux/arm64", or null. */
export const platformOf = (text: string): string | null => {
  const [os, arch, ...rest] = text.includes("/") ? text.toLowerCase().split("/") : ["linux", text.toLowerCase()];
  const name = { x86_64: "amd64", aarch64: "arm64" }[arch] ?? arch;
  return os === "linux" && rest.length <= 1 && PLATFORMS.some(([a]) => a === name) ? `linux/${name}` : null;
};
