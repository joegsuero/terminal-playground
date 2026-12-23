/** The files of images and containers, and what is mounted in them. */
import type { DockerEngine, ImageContent } from "@/lib/DockerEngine";
import { applyChanges, Changes, diffFiles } from "@/lib/fsChanges";
import { MountedFileSystem, transfer } from "@/lib/mounts";
import { newDirectory, newFile, VirtualFileSystem } from "@/lib/vfs";
import type { DockerContainer, DockerImage } from "@/types/types";
import { ImageConfig, ImageSpec, imageSpec, PATH } from "./catalog";
import { buildRootfs } from "./rootfs";

/** Docker writes these itself in every container. */
const MANAGED = new Set(["/etc/hosts", "/etc/hostname", "/etc/resolv.conf"]);

export const VOLUMES = "/var/lib/docker/volumes";
export const volumePath = (name: string) => `${VOLUMES}/${name}/_data`;

/** An empty image: what FROM scratch starts from. */
const SCRATCH: ImageSpec = { name: "scratch", os: "debian", size: "0B", version: "", config: { entrypoint: [], cmd: [], env: [`PATH=${PATH}`], workdir: "", user: "", ports: [], volumes: [] }, programs: [] };

export interface ImageDetails extends ImageContent {
  spec: ImageSpec;
  config: ImageConfig;
}

/** What is in an image: how it was made and how its containers behave. */
export const detailsOf = (engine: DockerEngine, id: string | undefined, ref: string): ImageDetails => {
  const image = engine.images.find((i) => i.id === id);
  const content: ImageContent = (id && engine.contents[id]) || contentByName(image, ref);
  const spec = content.base === "scratch" ? SCRATCH : imageSpec(content.base, content.tag)!;
  return { ...content, spec, config: content.config ?? spec.config };
};

/** An image of Docker Hub that is not here, or null when it does not exist. */
export const catalogDetails = (repository: string, tag: string): ImageDetails | null => {
  const spec = repository === "scratch" ? SCRATCH : imageSpec(repository, tag);
  return spec ? { base: spec.name, tag, changes: {}, spec, config: spec.config } : null;
};

/** For images of older saves, which only kept a name. */
const contentByName = (image: DockerImage | undefined, ref: string): ImageContent => {
  const base = image?.base ?? image?.repository ?? ref.replace(/:[^:/]*$/, "");
  if (imageSpec(base)) return { base, tag: image && !image.base ? image.tag : "latest", changes: {} };
  // One the user built: the sample app.
  const app = imageSpec("node", "16-alpine")!;
  const file = (content: string) => newFile("", content, "root");
  return {
    base: "node",
    tag: "16-alpine",
    changes: {
      "/app": newDirectory("", "drwxr-xr-x", "root"),
      "/app/package.json": file('{\n  "name": "app",\n  "version": "1.0.0",\n  "scripts": { "start": "node server.js" }\n}\n'),
      "/app/server.js": file('const http = require("http");\nhttp.createServer((req, res) => res.end("Hello from my-app!\\n")).listen(3000);\nconsole.log("Server listening on port 3000");\n'),
    },
    config: { ...app.config, cmd: ["npm", "start"], workdir: "/app", ports: [3000] },
  };
};

const pristine = new Map<string, VirtualFileSystem>();

/** The files of an image of the catalog. Shared: do not change them. */
export const baseFiles = (spec: ImageSpec, tag: string): VirtualFileSystem => {
  const key = `${spec.name}:${tag}`;
  let fs = pristine.get(key);
  if (!fs) {
    fs = new VirtualFileSystem({ "/": [] });
    if (spec.name !== "scratch") buildRootfs(spec, fs);
    pristine.set(key, fs);
  }
  return fs;
};

/** A copy of the files of an image, to change freely. */
export const imageFiles = (image: ImageDetails): MountedFileSystem => {
  // Entries are never changed in place, so copying the lists is enough.
  const fs = new MountedFileSystem({ ...baseFiles(image.spec, image.tag).save().data });
  applyChanges(fs, image.changes);
  return fs;
};

/** Make a directory of the computer Docker runs on, as the daemon does: it belongs to root. */
const makeHostDirectory = (host: VirtualFileSystem, path: string) => {
  path.split("/").slice(1).forEach((_, i, parts) => {
    const dir = `/${parts.slice(0, i + 1).join("/")}`;
    if (!host.exists(dir)) host.put(dir, newDirectory("", dir === "/var/lib/docker" ? "drwx--x---" : "drwxr-xr-x", "root"));
  });
};

export const createVolumeFiles = (engine: DockerEngine, name: string) => makeHostDirectory(engine.host, volumePath(name));
export const removeVolumeFiles = (engine: DockerEngine, name: string) => engine.host.remove(`${VOLUMES}/${name}`, true);

export interface MountSpec {
  /** Name of a volume, or a path of the host. */
  source: string;
  target: string;
  readOnly: boolean;
  isVolume: boolean;
}

export const parseMount = (m: string): MountSpec => {
  const [source, target, mode] = m.split(":");
  return { source, target, readOnly: (mode ?? "").split(",").includes("ro"), isVolume: !source.startsWith("/") };
};

const mountAll = (engine: DockerEngine, c: DockerContainer, fs: MountedFileSystem) => {
  for (const { source, target, readOnly, isVolume } of (c.mounts ?? []).map(parseMount)) {
    const from = isVolume ? volumePath(source) : source;
    if (!engine.host.exists(from)) makeHostDirectory(engine.host, from);
    // An empty volume starts with what the image has in that place.
    if (isVolume && engine.host.list(from).length === 0) {
      for (const child of fs.list(target)) transfer(fs, `${target}/${child.name}`, engine.host, `${from}/${child.name}`);
    }
    fs.mount({ at: target, source: from, from: engine.host, readOnly });
  }
};

/** The files a container sees: its image's, its own changes and its mounts. */
export const filesOf = (engine: DockerEngine, c: DockerContainer): MountedFileSystem => {
  let fs = engine.files.get(c.id);
  if (!fs) {
    fs = imageFiles(detailsOf(engine, c.imageId, c.image));
    applyChanges(fs, c.changes ?? {});
    mountAll(engine, c, fs);
    engine.files.set(c.id, fs);
  }
  return fs;
};

/** What a container changed in the files of its image. */
export const changesOf = (engine: DockerEngine, c: DockerContainer): Changes | undefined => {
  const fs = engine.files.get(c.id);
  if (!fs) return c.changes;
  return diffFiles(imageFiles(detailsOf(engine, c.imageId, c.image)), fs.own(), MANAGED);
};

/** Everything that sets these files apart from the base of the image: what a new image keeps. */
export const layerOf = (image: ImageDetails, fs: MountedFileSystem): Changes => diffFiles(baseFiles(image.spec, image.tag), fs.own(), MANAGED);
