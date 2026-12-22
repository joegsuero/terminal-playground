/** Image commands: pull, images, rmi, tag, build, save, load. */
import type { DockerEngine } from "@/lib/DockerEngine";
import { packImages, unpackImages } from "@/lib/imageArchive";
import type { DockerImage } from "@/types/types";
import { imageSpec, onDockerHub } from "./catalog";
import { detailsOf } from "./files";
import {
  DockerCommandFunction,
  ago,
  confirm,
  fail,
  findImage,
  newId,
  noise,
  parseOptions,
  parseRef,
  parseSize,
  refString,
  requireArgs,
  shortId,
  stableId,
  table,
} from "./util";

const DAY = 86_400_000;

const hubPath = (repository: string) => (repository.includes("/") ? repository : `library/${repository}`);

const pullDenied = (repository: string) =>
  `Error response from daemon: pull access denied for ${repository}, repository does not exist or may require 'docker login': denied: requested access to the resource is denied`;

/** Download an image from the simulated Docker Hub; returns the progress lines. */
const download = (engine: DockerEngine, ref: string): { image: DockerImage; lines: string[] } => {
  const { repository, tag } = parseRef(ref);
  const { name, size } = imageSpec(repository, tag)!;
  const seed = `${repository}:${tag}`;
  const layers = Array.from({ length: 2 + Math.floor(noise(seed) * 4) }, (_, i) => stableId(`${seed}/layer${i}`).slice(0, 12));
  const image: DockerImage = {
    id: `sha256:${stableId(seed)}`,
    repository,
    tag,
    size,
    created: new Date(Date.now() - (3 + Math.floor(noise(`${seed}/age`) * 30)) * DAY).toISOString(),
  };
  engine.setImages([...engine.images.filter((i) => !(i.repository === repository && i.tag === tag)), image]);
  engine.contents = { ...engine.contents, [image.id]: { base: name, tag, changes: {} } };
  return {
    image,
    lines: [
      `${tag}: Pulling from ${hubPath(repository)}`,
      ...layers.map((l) => `${l}: Pull complete`),
      `Digest: sha256:${stableId(`${seed}/digest`)}`,
      `Status: Downloaded newer image for ${refString({ repository, tag })}`,
    ],
  };
};

/**
 * The image for `docker run`/`create`, pulling it first when it is not local,
 * like the real daemon does.
 */
export const ensureImage = (engine: DockerEngine, ref: string): { image?: DockerImage; out: string[]; err?: string } => {
  const local = findImage(engine, ref);
  if (local) return { image: local, out: [] };
  const r = parseRef(ref);
  const out = [`Unable to find image '${refString(r)}' locally`];
  if (!onDockerHub(r.repository)) return { out, err: `docker: ${pullDenied(r.repository)}.\nSee 'docker run --help'.` };
  const { image, lines } = download(engine, ref);
  return { image, out: [...out, ...lines] };
};

export const pull: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("pull", args, { bool: ["-q", "--quiet", "-a", "--all-tags"], value: ["--platform"] });
  requireArgs("pull", o.positional, 1, "docker pull [OPTIONS] NAME[:TAG|@DIGEST]", true);
  const ref = o.positional[0];
  const r = parseRef(ref);
  const head = ref.includes(":") ? [] : ["Using default tag: latest"];
  const full = `docker.io/${hubPath(r.repository)}:${r.tag}`;
  if (!onDockerHub(r.repository)) {
    // An image you built or tagged yourself exists only on this machine.
    return { out: head.join("\n") || undefined, err: pullDenied(r.repository) };
  }
  if (findImage(engine, refString(r))) {
    const lines = [`${r.tag}: Pulling from ${hubPath(r.repository)}`, `Digest: sha256:${stableId(`${refString(r)}/digest`)}`, `Status: Image is up to date for ${refString(r)}`, full];
    return o.has("-q", "--quiet") ? full : [...head, ...lines].join("\n");
  }
  const { lines } = download(engine, refString(r));
  return o.has("-q", "--quiet") ? full : [...head, ...lines, full].join("\n");
};

/** `docker images`: newest first, one row per repository:tag. */
export const images: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("images", args, { bool: ["-a", "--all", "-q", "--quiet", "--digests", "--no-trunc"], value: ["-f", "--filter", "--format"] });
  if (o.get("--format")) fail("unknown flag: --format\nSee 'docker images --help'.");
  let list = [...engine.images].sort((a, b) => (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0));
  const want = o.positional[0];
  if (want) {
    const r = parseRef(want);
    list = list.filter((i) => i.repository === r.repository && (!want.includes(":") || i.tag === r.tag));
  }
  if (o.get("-f", "--filter") === "dangling=true") list = list.filter((i) => i.repository === "<none>");
  if (o.has("-q", "--quiet")) return list.map((i) => shortId(i.id)).join("\n");
  return table(
    ["REPOSITORY", "TAG", "IMAGE ID", "CREATED", "SIZE"],
    list.map((i) => [i.repository, i.tag, o.has("--no-trunc") ? i.id : shortId(i.id), ago(i.created), i.size])
  );
};

/** `docker rmi`: untag, and delete the image when no tag is left. */
export const rmi: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("rmi", args, { bool: ["-f", "--force", "--no-prune"] });
  requireArgs("rmi", o.positional, 1, "docker rmi [OPTIONS] IMAGE [IMAGE...]");
  const force = o.has("-f", "--force");
  const out: string[] = [];
  const err: string[] = [];

  for (const ref of o.positional) {
    const img = findImage(engine, ref);
    if (!img) {
      err.push(`Error response from daemon: No such image: ${ref}`);
      continue;
    }
    const tags = engine.images.filter((i) => i.id === img.id);
    const users = engine.containers.filter((c) => c.imageId === img.id);
    const byId = !tags.some((t) => ref === t.repository || ref === refString(t));

    if (!force && users.length && (byId || tags.length === 1)) {
      const running = users.find((c) => c.status === "running");
      err.push(
        running
          ? `Error response from daemon: conflict: unable to delete ${shortId(img.id)} (cannot be forced) - image is being used by running container ${shortId(running.id)}`
          : `Error response from daemon: conflict: unable to remove repository reference "${ref}" (must force) - container ${shortId(users[0].id)} is using its referenced image ${shortId(img.id)}`
      );
      continue;
    }
    if (!force && byId && tags.length > 1) {
      err.push(`Error response from daemon: conflict: unable to delete ${shortId(img.id)} (must be forced) - image is referenced in multiple repositories`);
      continue;
    }
    if (force && users.some((c) => c.status === "running")) {
      err.push(`Error response from daemon: conflict: unable to delete ${shortId(img.id)} (cannot be forced) - image is being used by running container ${shortId(users.find((c) => c.status === "running")!.id)}`);
      continue;
    }

    const untag = byId ? tags : [img];
    untag.filter((t) => t.repository !== "<none>").forEach((t) => out.push(`Untagged: ${refString(t)}`));
    engine.setImages(engine.images.filter((i) => !untag.includes(i)));
    if (!engine.images.some((i) => i.id === img.id)) out.push(`Deleted: ${img.id}`);
  }
  return { out: out.join("\n") || undefined, err: err.join("\n") || undefined };
};

/** `docker tag SOURCE TARGET`: another name for the same image id. */
export const tag: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("tag", args, {});
  requireArgs("tag", o.positional, 2, "docker tag SOURCE_IMAGE[:TAG] TARGET_IMAGE[:TAG]", true);
  const [source, target] = o.positional;
  const img = findImage(engine, source) ?? fail(`Error response from daemon: No such image: ${source}`);
  const r = parseRef(target);
  if (!/^[a-z0-9]([a-z0-9._/-]*[a-z0-9])?$/.test(r.repository)) {
    fail(`Error parsing reference: "${target}" is not a valid repository/tag: invalid reference format`);
  }
  const copy: DockerImage = { ...img, ...r };
  engine.setImages([...engine.images.filter((i) => !(i.repository === r.repository && i.tag === r.tag)), copy]);
  return "";
};

/** A dangling image: what is left when its name moves to a newer build. */
const orphan = (engine: DockerEngine, repository: string, tagName: string) => {
  engine.setImages(
    engine.images.map((i) =>
      i.repository === repository && i.tag === tagName ? { ...i, repository: "<none>", tag: "<none>" } : i
    )
  );
};

export const build: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("build", args, {
    bool: ["-q", "--quiet", "--no-cache", "--pull", "--rm"],
    value: ["-t", "--tag", "-f", "--file", "--build-arg", "--target", "--platform"],
  });
  requireArgs("build", o.positional, 1, "docker buildx build [OPTIONS] PATH | URL | -", true);
  const path = o.positional[0];
  if (![".", "./", "~/app", "/home/user/app"].includes(path)) {
    fail(`ERROR: unable to prepare context: path "${path}" not found`);
  }
  const file = o.get("-f", "--file") ?? "Dockerfile";
  if (file !== "Dockerfile" && file !== "./Dockerfile") {
    fail(`ERROR: failed to solve: failed to read dockerfile: open ${file}: no such file or directory`);
  }

  const id = `sha256:${newId()}`;
  const names = o.all("-t", "--tag").map(parseRef);
  names.forEach((n) => orphan(engine, n.repository, n.tag));
  const made: DockerImage[] = (names.length ? names : [{ repository: "<none>", tag: "<none>" }]).map((n) => ({
    id,
    ...n,
    size: "126MB",
    created: new Date().toISOString(),
  }));
  engine.setImages([...engine.images, ...made]);

  if (o.has("-q", "--quiet")) return id;
  const cached = !o.has("--no-cache");
  const steps = ["WORKDIR /app", "COPY package*.json ./", "RUN npm install", "COPY . ."];
  return [
    "[+] Building 4.2s (10/10) FINISHED",
    " => [internal] load build definition from Dockerfile",
    " => [internal] load .dockerignore",
    " => [internal] load metadata for docker.io/library/node:16-alpine",
    " => [1/5] FROM docker.io/library/node:16-alpine",
    " => [internal] load build context",
    ...steps.map((s, i) => ` => ${cached && i < 3 ? "CACHED " : ""}[${i + 2}/5] ${s}`),
    " => exporting to image",
    " => => exporting layers",
    ` => => writing image ${id}`,
    ...names.map((n) => ` => => naming to docker.io/${n.repository.includes("/") ? "" : "library/"}${refString(n)}`),
  ].join("\n");
};

export const save: DockerCommandFunction = (args, engine, { session, io }) => {
  const o = parseOptions("save", args, { value: ["-o", "--output"] });
  requireArgs("save", o.positional, 1, "docker save [OPTIONS] IMAGE [IMAGE...]");
  const file = o.get("-o", "--output");
  if (file === undefined && io.out === io.interpreter.screen) fail("cowardly refusing to save to a terminal. Use the -o flag or redirect");
  const saved = o.positional.map((ref) => {
    const img = findImage(engine, ref) ?? fail(`Error response from daemon: No such image: ${ref}`);
    // Saving by name keeps that name; saving by id keeps every name the image has.
    return ref === img.repository || ref === refString(img) ? [img] : engine.images.filter((i) => i.id === img.id);
  });
  const archive = packImages(saved.flat(), (id) => engine.contents[id]);
  if (file === undefined) return { raw: archive };
  if (!session.createFile(file, archive)) fail(`failed to save image: open ${file}: ${session.problem.toLowerCase()}`);
  return "";
};

export const load: DockerCommandFunction = (args, engine, { session, io }) => {
  const o = parseOptions("load", args, { bool: ["-q", "--quiet"], value: ["-i", "--input"] });
  const file = o.get("-i", "--input");
  if (file === undefined && !io.in) fail("requested load from stdin, but stdin is empty");
  const text = file === undefined ? { content: io.in!.rest() } : session.readForRedirect(file);
  if ("error" in text) return { err: `open ${file}: ${text.error.toLowerCase()}` };
  const archived = unpackImages(text.content) ?? fail("open /var/lib/docker/tmp/docker-import/repositories: no such file or directory");
  const out: string[] = [];
  for (const { content, ...img } of archived) {
    if (content) engine.contents = { ...engine.contents, [img.id]: content };
    engine.setImages([...engine.images.filter((i) => !(i.repository === img.repository && i.tag === img.tag && img.repository !== "<none>")), img]);
    out.push(img.repository === "<none>" ? `Loaded image ID: ${img.id}` : `Loaded image: ${refString(img)}`);
  }
  return out.join("\n");
};

export const imagePrune: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("image prune", args, { bool: ["-f", "--force", "-a", "--all"] });
  const all = o.has("-a", "--all");
  const { prefix, note } = confirm(
    o.has("-f", "--force"),
    all ? "WARNING! This will remove all images without at least one container associated to them." : "WARNING! This will remove all dangling images."
  );
  const inUse = new Set(engine.containers.map((c) => c.imageId));
  const gone = engine.images.filter((i) => !inUse.has(i.id) && (all || i.repository === "<none>"));
  engine.setImages(engine.images.filter((i) => !gone.includes(i)));
  const body = gone.length
    ? `Deleted Images:\n${gone.map((i) => (i.repository === "<none>" ? `deleted: ${i.id}` : `untagged: ${refString(i)}\ndeleted: ${i.id}`)).join("\n")}\n\n`
    : "";
  return { out: `${prefix}${body}Total reclaimed space: 0B`, note };
};

/** `docker inspect` for an image. */
export const imageJson = (engine: DockerEngine, img: DockerImage) => {
  const { config } = detailsOf(engine, img.id, refString(img));
  const tags = engine.images.filter((i) => i.id === img.id && i.repository !== "<none>").map(refString);
  return {
    Id: img.id,
    RepoTags: tags,
    RepoDigests: tags.length ? [`${img.repository}@sha256:${stableId(`${refString(img)}/digest`)}`] : [],
    Created: img.created,
    Config: {
      User: config.user,
      ExposedPorts: config.ports.length > 0 ? Object.fromEntries(config.ports.map((p) => [`${p}/tcp`, {}])) : null,
      Env: config.env,
      Cmd: config.cmd.length > 0 ? config.cmd : null,
      Volumes: config.volumes.length > 0 ? Object.fromEntries(config.volumes.map((v) => [v, {}])) : null,
      WorkingDir: config.workdir,
      Entrypoint: config.entrypoint.length > 0 ? config.entrypoint : null,
    },
    Architecture: "amd64",
    Os: "linux",
    Size: parseSize(img.size),
  };
};
