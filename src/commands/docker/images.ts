/** Image commands: pull, push, images, rmi, tag, save, load, search, export, import and image prune. */
import type { DockerEngine } from "@/lib/DockerEngine";
import { ArchiveEntry, gunzip, packTar, unpackTar } from "@/lib/archive";
import type { Changes } from "@/lib/fsChanges";
import { packImages, unpackImages } from "@/lib/imageArchive";
import type { ShellSession } from "@/lib/ShellSession";
import { FileSystemItem, newDirectory, newFile, newLink, VirtualFileSystem } from "@/lib/vfs";
import { parseUrl } from "@/lib/web";
import type { DockerImage } from "@/types/types";
import { changeConfig } from "./imageConfig";
import { hubSearch, ImageConfig, imageSpec, Os, PATH } from "./catalog";
import { globRegex } from "@/lib/glob";
import { emit, emitContainer } from "./events";
import { detailsOf, filesOf } from "./files";
import { healthJson } from "./health";
import { digestOf, findRemote, fullName, platformOf, splitName, upload } from "./registry";
import { formatRows } from "./template";
import { USAGE } from "./usage";
import {
  ago,
  Client,
  DockerCommandFunction,
  DockerError,
  fail,
  findImage,
  formatSize,
  hasLabel,
  keep,
  newId,
  noise,
  parseRef,
  parseSize,
  publishedAt,
  pruneCommand,
  readOptions,
  refString,
  requireArgs,
  requireContainer,
  shortId,
  stableId,
} from "./util";

const NEVER = "0001-01-01T00:00:00Z";
const isNamed = (i: DockerImage) => i.repository !== "<none>";
const daemon = (text: string) => fail(`Error response from daemon: ${text}`);

/** Labels of an image. */
const labelsOf = (engine: DockerEngine, i: DockerImage) => detailsOf(engine, i.id, refString(i)).config.labels;

/** What a registry calls it, or undefined for an image that only exists here. */
const digestFor = (engine: DockerEngine, i: DockerImage): string | undefined => {
  if (!isNamed(i)) return undefined;
  const { path } = splitName(i.repository);
  const content = engine.contents[i.id];
  const pushed = engine.pushed.get(`${i.id} ${refString(i)}`);
  if (pushed) return pushed;
  const plain = content && !content.config && Object.keys(content.changes).length === 0 && imageSpec(i.repository)?.name === content.base && content.tag === i.tag;
  return plain ? digestOf(path, i.tag) : undefined;
};

const ONE_LAYER = new Set(["alpine", "ubuntu", "debian", "busybox", "hello-world"]);
const layersOf = (ref: string) => Array.from({ length: ONE_LAYER.has(ref.split(":")[0]) ? 1 : 2 + Math.floor(noise(ref) * 4) }, (_, i) => stableId(`${ref}/layer${i}`).slice(0, 12));

const put = (engine: DockerEngine, image: DockerImage) => {
  // The name moves: the image that had it stays, without one.
  const moved = engine.images.find((i) => i.repository === image.repository && i.tag === image.tag && i.id !== image.id);
  engine.setImages([
    ...engine.images.filter((i) => !(i.repository === image.repository && i.tag === image.tag)),
    ...(moved && !engine.images.some((i) => i.id === moved.id && i !== moved) && engine.containers.some((c) => c.imageId === moved.id) ? [{ ...moved, repository: "<none>", tag: "<none>" }] : []),
    image,
  ]);
};

/** Download an image; returns the progress lines. Throws what the daemon says when it is not there. */
const download = (engine: DockerEngine, ref: string, platform?: string): { image: DockerImage; lines: string[] } => {
  const { repository, tag } = parseRef(ref);
  const found = findRemote(engine, ref);
  const name = refString({ repository, tag });
  const own = platform === undefined ? "linux/amd64" : platformOf(platform) ?? daemon(`no matching manifest for ${platform} in the manifest list entries`);
  const foreign = own === "linux/amd64" ? undefined : own;
  const local = findImage(engine, name);
  let image: DockerImage;
  let digest: string;
  if (found.kind === "pushed") {
    digest = found.digest;
    const { content, ...rest } = found.image;
    image = { ...rest, repository, tag };
    if (content) engine.contents = { ...engine.contents, [image.id]: content };
  } else {
    const spec = imageSpec(repository, tag)!;
    const seed = `${splitName(repository).path}:${tag}`;
    digest = digestOf(splitName(repository).path, tag);
    image = {
      id: `sha256:${stableId(seed + (foreign ?? ""))}`,
      repository,
      tag,
      size: spec.size,
      created: publishedAt(splitName(repository).path, tag),
    };
    if (local?.id !== image.id) engine.contents = { ...engine.contents, [image.id]: { base: spec.name, tag, changes: {}, ...(foreign && { platform: foreign }) } };
  }
  const head = [`${tag}: Pulling from ${splitName(repository).domain ? splitName(repository).path : fullName(repository).replace("docker.io/", "")}`];
  const fresh = local?.id !== image.id;
  if (fresh) {
    put(engine, image);
    if (found.kind === "pushed") engine.pushed.set(`${image.id} ${name}`, digest);
    head.push(...layersOf(name).map((l) => `${l}: Pull complete`));
  }
  emit(engine, "image", "pull", name, { name: repository });
  return { image: fresh ? image : local!, lines: [...head, `Digest: ${digest}`, `Status: ${fresh ? "Downloaded newer image" : "Image is up to date"} for ${name}`] };
};

export interface PullOptions {
  policy?: string;
  platform?: string;
}

/**
 * The image for `docker run`/`create`, pulling it first when it is not local,
 * like the real daemon does.
 */
export const ensureImage = (engine: DockerEngine, ref: string, { policy = "missing", platform }: PullOptions = {}): { image?: DockerImage; out: string[]; err?: string } => {
  const local = findImage(engine, ref);
  const see = "\nSee 'docker run --help'.";
  const wanted = platform && (platformOf(platform) ?? platform);
  const have = local && (engine.contents[local.id]?.platform ?? "linux/amd64");
  if (policy === "never" && !local) return { out: [], err: `docker: Error response from daemon: No such image: ${refString(parseRef(ref))}.${see}` };
  if (local && policy !== "always" && (!wanted || wanted === have)) {
    if (!wanted && have !== "linux/amd64") return { image: local, out: [`WARNING: The requested image's platform (${have}${have === "linux/arm64" ? "/v8" : ""}) does not match the detected host platform (linux/amd64/v3) and no specific platform was requested`] };
    return { image: local, out: [] };
  }
  const out = local ? [] : [`Unable to find image '${refString(parseRef(ref))}' locally`];
  try {
    const { image, lines } = download(engine, refString(parseRef(ref)), platform);
    return { image, out: [...out, ...lines] };
  } catch (e) {
    if (!(e instanceof DockerError)) throw e;
    if (e.note) throw new DockerError(`${out.map((l) => `${l}\n`).join("")}docker: ${e.message}.${see}`, e.note);
    return { out, err: `docker: ${e.message}.${see}` };
  }
};

export const pull: DockerCommandFunction = (args, engine) => {
  const o = readOptions("pull", args);
  requireArgs("pull", o.positional, 1, USAGE.pull.usage, true);
  const [ref] = o.positional;
  checkReference(ref);
  const r = parseRef(ref);
  const quiet = o.has("-q", "--quiet");
  const head = quiet || r.tag !== "latest" || /:latest$/.test(ref) ? [] : ["Using default tag: latest"];
  try {
    const { lines } = download(engine, refString(r), o.get("--platform"));
    return [...head, ...(quiet ? [] : lines), `${fullName(r.repository)}:${r.tag}`].join("\n");
  } catch (e) {
    if (!(e instanceof DockerError)) throw e;
    return { out: head.join("\n") || undefined, err: e.message, note: e.note };
  }
};

const checkReference = (ref: string) => {
  const { repository, tag } = parseRef(ref);
  const { path } = splitName(repository);
  if (/[A-Z]/.test(path)) fail("invalid reference format: repository name (" + (path.includes("/") ? path : `library/${path}`) + ") must be lowercase");
  if (!/^[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*(\/[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*)*$/.test(path) || !/^[\w][\w.-]{0,127}$/.test(tag)) fail("invalid reference format");
};

/** `docker images`: newest first, one row per repository:tag. */
export const images: DockerCommandFunction = (args, engine) => {
  const o = readOptions("images", args);
  if (o.positional.length > 1) fail(`"docker images" requires at most 1 argument.\nSee 'docker images --help'.\n\nUsage:  ${USAGE.images.usage}\n\nList images`);
  let list = [...engine.images].sort((a, b) => (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0));
  const want = o.positional[0];
  if (want) {
    const r = parseRef(want);
    const name = globRegex(r.repository);
    list = list.filter((i) => name.test(i.repository) && (r.tag === "latest" && !/:latest$/.test(want) ? true : globRegex(r.tag).test(i.tag)));
  }
  const made = (ref: string) => Date.parse((findImage(engine, ref) ?? daemon(`No such image: ${refString(parseRef(ref))}`)).created);
  list = keep(list, o.all("-f", "--filter"), {
    dangling: (i, v) => (/^(true|1|false|0)$/.test(v) ? !isNamed(i) === /^(true|1)$/.test(v) : daemon(`invalid filter 'dangling=${v}'`)),
    reference: (i, v) => globRegex(v).test(i.repository) || globRegex(v).test(refString(i)) || (!v.includes("/") && globRegex(v).test(refString(i).split("/").pop()!)),
    label: (i, v) => hasLabel(labelsOf(engine, i), v),
    before: (i, v) => Date.parse(i.created) < made(v),
    since: (i, v) => Date.parse(i.created) > made(v),
  });
  const full = o.has("--no-trunc");
  const format = o.get("--format");
  if (o.has("-q", "--quiet") && !format) return list.map((i) => (full ? i.id : shortId(i.id))).join("\n");
  const rows = list.map((i) => ({
    Containers: "N/A",
    Repository: i.repository,
    Tag: i.tag,
    ID: full ? i.id : shortId(i.id),
    Digest: digestFor(engine, i) ?? "<none>",
    CreatedSince: ago(i.created),
    CreatedAt: `${i.created.slice(0, 19).replace("T", " ")} +0000 UTC`,
    Size: i.size,
    SharedSize: "N/A",
    UniqueSize: "N/A",
    VirtualSize: i.size,
  }));
  const usual = `table {{.Repository}}\t{{.Tag}}\t${o.has("--digests") ? "{{.Digest}}\t" : ""}{{.ID}}\t{{.CreatedSince}}\t{{.Size}}`;
  return formatRows(format === undefined || format === "table" ? usual : format, rows, { Repository: "REPOSITORY", Tag: "TAG", ID: "IMAGE ID", Digest: "DIGEST", CreatedSince: "CREATED", CreatedAt: "CREATED AT", Size: "SIZE", Containers: "CONTAINERS", SharedSize: "SHARED SIZE", UniqueSize: "UNIQUE SIZE", VirtualSize: "VIRTUAL SIZE" });
};

/** Push an image under one of its names. Returns what the command prints. */
export const pushImage = (engine: DockerEngine, image: DockerImage): { lines: string[]; digest: string; mine: boolean } => {
  const { digest, mine } = upload(engine, { ...image, content: engine.contents[image.id] });
  engine.pushed.set(`${image.id} ${refString(image)}`, digest);
  emit(engine, "image", "push", refString(image), { name: image.repository });
  const layers = layersOf(refString(image));
  return { digest, mine, lines: [...layers.map((l) => `${l}: Pushed`), `${image.tag}: digest: ${digest} size: ${950 + layers.length * 420}`] };
};

export const push: DockerCommandFunction = (args, engine) => {
  const o = readOptions("push", args);
  requireArgs("push", o.positional, 1, USAGE.push.usage, true);
  const [ref] = o.positional;
  const { repository, tag } = parseRef(ref);
  const every = o.has("-a", "--all-tags");
  if (every && ref.slice(ref.lastIndexOf("/") + 1).includes(":")) fail("tag can't be used with --all-tags/-a");
  const quiet = o.has("-q", "--quiet");
  const list = every ? engine.images.filter((i) => i.repository === repository) : engine.images.filter((i) => i.repository === repository && i.tag === tag);
  const head = [...(!every && !quiet && !ref.slice(ref.lastIndexOf("/") + 1).includes(":") ? ["Using default tag: latest"] : []), ...(quiet ? [] : [`The push refers to repository [${fullName(repository)}]`])];
  if (list.length === 0) return { out: head.join("\n") || undefined, err: `An image does not exist locally with the tag: ${repository}` };
  try {
    const done = list.map((i) => pushImage(engine, i));
    return {
      out: [...head, ...(quiet ? list.map((i) => `${fullName(repository)}:${i.tag}`) : done.flatMap((d) => d.lines))].join("\n"),
      note: done.some((d) => !d.mine) ? "(simulated: it went to a Docker Hub that only exists in this browser, and docker pull finds it there)" : undefined,
    };
  } catch (e) {
    if (!(e instanceof DockerError)) throw e;
    return { out: head.join("\n") || undefined, err: e.message.replace(/^Error response from daemon: /, ""), note: e.note };
  }
};

/** `docker rmi`: untag, and delete the image when no tag is left. */
export const rmi: DockerCommandFunction = (args, engine) => {
  const o = readOptions("rmi", args);
  requireArgs("rmi", o.positional, 1, USAGE.rmi.usage);
  const force = o.has("-f", "--force");
  const out: string[] = [];
  const err: string[] = [];

  for (const ref of o.positional) {
    const img = findImage(engine, ref);
    if (!img) {
      if (!force) err.push(`Error response from daemon: No such image: ${/^(sha256:)?[0-9a-f]{12,64}$/.test(ref) ? ref : refString(parseRef(ref))}`);
      continue;
    }
    const tags = engine.images.filter((i) => i.id === img.id);
    const users = engine.containers.filter((c) => c.imageId === img.id);
    const byId = !tags.some((t) => ref === t.repository || ref === refString(t));
    const running = users.find((c) => c.status === "running");

    if (byId || tags.length === 1) {
      if (running && (byId || !force)) {
        err.push(byId ? `Error response from daemon: conflict: unable to delete ${shortId(img.id)} (cannot be forced) - image is being used by running container ${shortId(running.id)}` : `Error response from daemon: conflict: unable to remove repository reference "${ref}" (must force) - container ${shortId(running.id)} is using its referenced image ${shortId(img.id)}`);
        continue;
      }
      if (users.length > 0 && !force) {
        err.push(byId ? `Error response from daemon: conflict: unable to delete ${shortId(img.id)} (must be forced) - image is being used by stopped container ${shortId(users[0].id)}` : `Error response from daemon: conflict: unable to remove repository reference "${ref}" (must force) - container ${shortId(users[0].id)} is using its referenced image ${shortId(img.id)}`);
        continue;
      }
    }
    if (!force && byId && tags.length > 1) {
      err.push(`Error response from daemon: conflict: unable to delete ${shortId(img.id)} (must be forced) - image is referenced in multiple repositories`);
      continue;
    }

    const untag = byId ? tags : [img];
    for (const t of untag.filter(isNamed)) {
      out.push(`Untagged: ${refString(t)}`);
      emit(engine, "image", "untag", img.id, { name: refString(t) });
    }
    engine.setImages(engine.images.filter((i) => !untag.includes(i)));
    if (engine.images.some((i) => i.id === img.id)) continue;
    // A container still runs from it: it stays, without a name.
    if (running) engine.setImages([...engine.images, { ...img, repository: "<none>", tag: "<none>" }]);
    else {
      out.push(`Deleted: ${img.id}`);
      emit(engine, "image", "delete", img.id, { name: img.id });
    }
  }
  return { out: out.join("\n") || undefined, err: err.join("\n") || undefined };
};

/** `docker tag SOURCE TARGET`: another name for the same image id. */
export const tag: DockerCommandFunction = (args, engine) => {
  const o = readOptions("tag", args);
  requireArgs("tag", o.positional, 2, USAGE.tag.usage, true);
  const [source, target] = o.positional;
  const img = findImage(engine, source) ?? daemon(`No such image: ${refString(parseRef(source))}`);
  const r = parseRef(target);
  if (!/^[a-z0-9]([a-z0-9._:/-]*[a-z0-9])?$/.test(r.repository)) {
    fail(`Error parsing reference: "${target}" is not a valid repository/tag: invalid reference format${/[A-Z]/.test(r.repository) ? ": repository name must be lowercase" : ""}`);
  }
  const copy: DockerImage = { ...img, ...r };
  put(engine, copy);
  engine.setImages(engine.images.filter((i) => i.id !== img.id || isNamed(i)));
  emit(engine, "image", "tag", img.id, { name: refString(r) });
  return "";
};

// ---- Archives --------------------------------------------------------------------------

/** Where an archive goes: the file of -o, or standard output unless it is the screen. */
const deliver = (archive: string, file: string | undefined, { session }: Client, what: string) => {
  if (file === undefined) return { raw: archive };
  if (!session.createFile(file, archive)) fail(`failed to ${what}: open ${file}: ${session.problem.toLowerCase()}`);
  return "";
};
export const refuseScreen = (file: string | undefined, { io }: Client, instead = "Use the -o flag or redirect") => {
  if (file === undefined && io.out === io.interpreter.screen) fail(`cowardly refusing to save to a terminal. ${instead}`);
};

export const save: DockerCommandFunction = (args, engine, client) => {
  const o = readOptions("save", args);
  requireArgs("save", o.positional, 1, USAGE.save.usage);
  const file = o.get("-o", "--output");
  refuseScreen(file, client);
  const saved = o.positional.map((ref) => {
    const img = findImage(engine, ref) ?? daemon(`No such image: ${refString(parseRef(ref))}`);
    // Saving by name keeps that name; saving by id keeps every name the image has.
    return ref === img.repository || ref === refString(img) ? [img] : engine.images.filter((i) => i.id === img.id);
  });
  const archive = packImages(saved.flat(), (id) => engine.contents[id]);
  return deliver(archive, file, client, "save image");
};

export const load: DockerCommandFunction = (args, engine, { session, io }) => {
  const o = readOptions("load", args);
  const file = o.get("-i", "--input");
  if (file === undefined && !io.in) fail("requested load from stdin, but stdin is empty");
  const text = file === undefined ? { content: io.in!.rest() } : session.readForRedirect(file);
  if ("error" in text) return { err: `open ${file}: ${text.error.toLowerCase()}` };
  const plain = gunzip(text.content) ?? text.content;
  const archived = unpackImages(plain) ?? fail("open /var/lib/docker/tmp/docker-import/repositories: no such file or directory");
  const out: string[] = [];
  for (const { content, ...img } of archived) {
    if (content) engine.contents = { ...engine.contents, [img.id]: content };
    if (isNamed(img)) put(engine, img);
    else if (!engine.images.some((i) => i.id === img.id)) engine.setImages([...engine.images, img]);
    emit(engine, "image", "load", img.id, { name: isNamed(img) ? refString(img) : img.id });
    out.push(isNamed(img) ? `Loaded image: ${refString(img)}` : `Loaded image ID: ${img.id}`);
  }
  return out.join("\n");
};

export const entriesOf = (fs: Pick<VirtualFileSystem, "list">, dir = ""): ArchiveEntry[] =>
  fs.list(dir || "/").flatMap((i) => {
    const path = `${dir}/${i.name}`;
    const { permissions, owner, group } = i;
    const own = { permissions, owner, group, modified: new Date(i.modified).toISOString() };
    return i.type === "directory" ? [{ path: `${path.slice(1)}/`, ...own }, ...entriesOf(fs, path)] : [{ path: path.slice(1), ...(i.type === "link" ? { target: i.target } : { content: i.content ?? "" }), ...own }];
  });

/** The files of an archive, each with the path it has from where it is opened. */
export const itemsIn = (entries: ArchiveEntry[]): [path: string, item: FileSystemItem][] =>
  entries.flatMap((e) => {
    const path = `/${e.path.replace(/^\.?\//, "").replace(/\/$/, "")}`;
    if (path === "/") return [];
    const item = e.path.endsWith("/") ? newDirectory("", e.permissions, e.owner) : e.target !== undefined ? newLink("", e.target, e.owner, e.group) : newFile("", e.content ?? "", e.owner, e.permissions, e.group);
    return [[path, { ...item, name: path.slice(path.lastIndexOf("/") + 1), modified: new Date(e.modified) }]];
  });

/** `docker export`: the files of a container, without what is mounted and without its history. */
export const exportContainer: DockerCommandFunction = (args, engine, client) => {
  const o = readOptions("export", args);
  requireArgs("export", o.positional, 1, USAGE.export.usage, true);
  const file = o.get("-o", "--output");
  refuseScreen(file, client);
  const c = requireContainer(engine, o.positional[0]);
  const archive = packTar(entriesOf(filesOf(engine, c).own()));
  emitContainer(engine, c, "export");
  return deliver(archive, file, client, "export container");
};

const readSource = (source: string, session: ShellSession, io: Client["io"]): string => {
  if (source === "-") return io.in?.rest() ?? "";
  if (/^https?:\/\//.test(source)) {
    const res = session.request(parseUrl(source)!);
    return "error" in res || res.status >= 400 ? daemon(`failed to download image from ${source}: ${"error" in res ? "no such host" : `${res.status} ${res.reason}`}`) : res.body;
  }
  const text = session.readForRedirect(source);
  return "error" in text ? fail(`open ${source}: ${text.error.toLowerCase()}`) : text.content;
};

/** `docker import`: an image with those files and nothing else, not even a command. */
export const importImage: DockerCommandFunction = (args, engine, { session, io }) => {
  const o = readOptions("import", args);
  requireArgs("import", o.positional, 1, USAGE.import.usage);
  const [source, name] = o.positional;
  const archive = readSource(source, session, io);
  const entries = unpackTar(gunzip(archive) ?? archive) ?? daemon("archive/tar: invalid tar header");
  const changes: Changes = Object.fromEntries(itemsIn(entries));
  const os = changes["/etc/os-release"]?.content?.match(/^ID="?(alpine|ubuntu|debian)/m)?.[1] as Os | undefined;
  const config: ImageConfig = { entrypoint: [], cmd: [], env: [`PATH=${PATH}`], workdir: "", user: "", ports: [], volumes: [] };
  changeConfig(config, o.all("-c", "--change"));
  const size = Object.values(changes).reduce((n, i) => n + (i?.type === "file" ? i.size : 0), 0);
  const id = `sha256:${newId()}`;
  const comment = o.get("-m", "--message") ?? `Imported from ${source}`;
  const r = name ? parseRef(name) : { repository: "<none>", tag: "<none>" };
  const image: DockerImage = { id, ...r, size: formatSize(size), created: new Date().toISOString() };
  engine.contents = { ...engine.contents, [id]: { base: "scratch", tag: "latest", os, changes, config, comment, history: [{ command: "", size, created: image.created, comment }] } };
  if (name) put(engine, image);
  else engine.setImages([...engine.images, image]);
  emit(engine, "image", "import", id, { name: name ? refString(r) : id });
  return id;
};

// ---- search / prune / inspect -------------------------------------------------------------

export const search: DockerCommandFunction = (args) => {
  const o = readOptions("search", args);
  requireArgs("search", o.positional, 1, USAGE.search.usage, true);
  const term = o.positional[0].replace(/^library\//, "").toLowerCase();
  const limit = Number(o.get("--limit") ?? 25);
  if (!(limit >= 1 && limit <= 100)) daemon(`invalid limit ${o.get("--limit")}: must be between 1 and 100`);
  const list = keep(hubSearch(term), o.all("-f", "--filter"), {
    "is-official": (r, v) => r.official === (v === "true"),
    "is-automated": (_, v) => v === "false",
    stars: (r, v) => (/^\d+$/.test(v) ? r.stars >= Number(v) : daemon(`invalid filter 'stars=${v}'`)),
  }).slice(0, limit);
  const cut = (text: string) => (o.has("--no-trunc") || text.length <= 45 ? text : `${text.slice(0, 44)}…`);
  const rows = list.map((r) => ({ Name: r.name, Description: cut(r.about), StarCount: String(r.stars), IsOfficial: r.official ? "[OK]" : "" }));
  const format = o.get("--format");
  const text = formatRows(format === undefined || format === "table" ? "table {{.Name}}\t{{.Description}}\t{{.StarCount}}\t{{.IsOfficial}}" : format, rows, { Name: "NAME", Description: "DESCRIPTION", StarCount: "STARS", IsOfficial: "OFFICIAL" });
  return { out: text, note: "(a short list of well-known images that this playground can run, not the whole Docker Hub)" };
};

/** Remove images nobody uses; the text of what went, and what they weighed. */
export const pruneImages = (engine: DockerEngine, all: boolean, wanted: (x: { created?: string; labels?: Record<string, string> }) => boolean): { text: string; freed: number } => {
  const inUse = new Set(engine.containers.map((c) => c.imageId));
  const gone = engine.images.filter((i) => !inUse.has(i.id) && (all || !isNamed(i)) && wanted({ created: i.created, labels: labelsOf(engine, i) }));
  engine.setImages(engine.images.filter((i) => !gone.includes(i)));
  const deleted = [...new Set(gone.map((i) => i.id))].filter((id) => !engine.images.some((i) => i.id === id));
  for (const id of deleted) emit(engine, "image", "delete", id, { name: id });
  const list = gone.map((i, at) => [...(isNamed(i) ? [`untagged: ${refString(i)}`] : []), ...(deleted.includes(i.id) && gone.findIndex((x) => x.id === i.id) === at ? [`deleted: ${i.id}`] : [])].join("\n"));
  return { text: gone.length ? `Deleted Images:\n${list.join("\n")}` : "", freed: deleted.reduce((n, id) => n + parseSize(gone.find((i) => i.id === id)!.size), 0) };
};

export const imagePrune = pruneCommand(
  "image prune",
  (o) => (o.has("-a", "--all") ? "WARNING! This will remove all images without at least one container associated to them." : "WARNING! This will remove all dangling images."),
  (engine, o, wanted) => {
    const { text, freed } = pruneImages(engine, o.has("-a", "--all"), wanted);
    return `${text && `${text}\n\n`}Total reclaimed space: ${formatSize(freed)}`;
  }
);

/** `docker inspect` for an image. */
export const imageJson = (engine: DockerEngine, img: DockerImage) => {
  const details = detailsOf(engine, img.id, refString(img));
  const { config } = details;
  const names = engine.images.filter((i) => i.id === img.id && isNamed(i));
  const ports = [...config.ports.map((p) => `${p}/tcp`), ...(config.udp ?? []).map((p) => `${p}/udp`)];
  return {
    Id: img.id,
    RepoTags: names.map(refString),
    RepoDigests: names.flatMap((i) => digestFor(engine, i) ?? []).map((d, n) => `${names[n].repository}@${d}`),
    Parent: "",
    Comment: details.comment ?? (details.history ? "buildkit.dockerfile.v0" : ""),
    Created: img.created,
    DockerVersion: "",
    Author: details.author ?? "",
    Config: {
      Hostname: "",
      User: config.user,
      ExposedPorts: ports.length > 0 ? Object.fromEntries(ports.map((p) => [p, {}])) : null,
      Env: config.env,
      Cmd: config.cmd.length > 0 ? config.cmd : null,
      ...(config.healthcheck && { Healthcheck: healthJson(config.healthcheck) }),
      Volumes: config.volumes.length > 0 ? Object.fromEntries(config.volumes.map((v) => [v, {}])) : null,
      WorkingDir: config.workdir,
      Entrypoint: config.entrypoint.length > 0 ? config.entrypoint : null,
      OnBuild: config.onbuild ?? null,
      Labels: config.labels ?? null,
      ...(config.stopSignal && { StopSignal: config.stopSignal }),
      ...(config.shell && { Shell: config.shell }),
    },
    Architecture: details.platform?.split("/")[1] ?? "amd64",
    ...(details.platform === "linux/arm64" && { Variant: "v8" }),
    Os: "linux",
    Size: parseSize(img.size),
    GraphDriver: { Data: { UpperDir: `/var/lib/docker/overlay2/${stableId(img.id)}/diff` }, Name: "overlay2" },
    RootFS: { Type: "layers", Layers: layersOf(refString(img)).map((l) => `sha256:${stableId(l)}`) },
    Metadata: { LastTagTime: NEVER },
  };
};
