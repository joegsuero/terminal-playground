/**
 * Framework-agnostic state of the simulated Docker daemon (containers, images,
 * volumes and networks) and of the computer it runs on.
 * Shared by every tmux pane and persisted to localStorage.
 *
 * A new engine starts like a fresh Docker install: no containers, no images,
 * only the three built-in networks. The Docker lessons build everything up
 * from there, so their steps match what the learner sees.
 */
import { DockerContainer, DockerImage } from "@/types/types";
import type { ContainerNetwork } from "./ContainerSession";
import { APP_DIR, createDockerHost } from "./dockerHost";
import type { Changes } from "./fsChanges";
import { packImages, PackedImage } from "./imageArchive";
import type { MountedFileSystem } from "./mounts";
import { VirtualFileSystem } from "./vfs";
import type { ImageConfig, Os } from "@/commands/docker/catalog";
import type { DockerEvent } from "@/commands/docker/events";
import { changesOf, removeVolumeFiles } from "@/commands/docker/files";
import type { HealthCheck } from "@/commands/docker/health";
import type { ContainerProcess } from "@/commands/docker/runtime";

export interface DockerVolume {
  name: string;
  driver: string;
  createdAt: string;
  labels?: Record<string, string>;
  /** `volume create -o`. */
  options?: Record<string, string>;
}

export interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  createdAt: string;
  /** Start of its addresses: "172.18". */
  subnet?: string;
  /** As it was asked for, when it is not the usual /16: "10.5.0.0/24". */
  cidr?: string;
  gateway?: string;
  /** Part of the subnet the containers get their addresses from (--ip-range). */
  ipRange?: string;
  labels?: Record<string, string>;
  options?: Record<string, string>;
  attachable?: boolean;
  /** No way out to the internet. */
  internal?: boolean;
  /** bridge, host and none: always present, cannot be removed. */
  builtin?: boolean;
}

/** What is in an image, however many names it has. */
export interface ImageContent {
  /** Image of the catalog it is built on, and its tag. */
  base: string;
  tag: string;
  /** What was added to, changed in and removed from the files of the base. */
  changes: Changes;
  /** System of an image that came from a plain archive (docker import). */
  os?: Os;
  /** "linux/arm64", when it is not this computer's. */
  platform?: string;
  author?: string;
  comment?: string;
  /** When it differs from the base's. */
  config?: ImageConfig;
  /** The steps it was made with, for `docker history`. */
  history?: BuildLayer[];
}

export interface BuildLayer {
  command: string;
  size: number;
  created?: string;
  comment?: string;
}

/** What a step of a build left, to skip it the next time. */
export interface CachedStep {
  changes: Changes;
  size: number;
  workdir?: string;
  /** The instruction it came from. */
  about?: string;
  /** When it was made and last used, in milliseconds since 1970, and how many times. */
  created?: number;
  used?: number;
  uses?: number;
}

export interface DockerEngineData {
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
  /** The files of the computer Docker runs on. */
  host: VirtualFileSystem;
  /** Image id -> what is in it. */
  contents: Record<string, ImageContent>;
  /** Registry -> who is logged in. No password is kept, nor asked to anyone. */
  logins: Record<string, string>;
  /** What was pushed to the simulated Docker Hub, by its name. */
  hub: PackedImage[];
  digests: Record<string, string>;
}

/** Lines of its log a container keeps between visits. */
const SAVED_LOGS = 200;

const BOOT = "2026-01-01T00:00:00.000Z";

export const builtinNetworks = (): DockerNetwork[] => [
  { id: "8d1f0b6e47a2c93155e0b7d2a1f9c8e43b6d05a7e2c1f98b4d3a6e0c7b25f914", name: "bridge", driver: "bridge", createdAt: BOOT, builtin: true },
  { id: "f3a92c71d0e8b45a6c1d9e2f7b38a04c5e6d1f2a9b0c7e83d4f5a6b1c2e9d0f7", name: "host", driver: "host", createdAt: BOOT, builtin: true },
  { id: "5b7e0d94a1c3f2e86d0b9a7c4e1f3d2a8b6c5e0f9d7a3b1c2e4f6a8d0c9b7e15", name: "none", driver: "null", createdAt: BOOT, builtin: true },
];

export class DockerEngine implements Omit<DockerEngineData, "digests"> {
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
  readonly host: VirtualFileSystem;
  contents: Record<string, ImageContent>;
  logins: Record<string, string>;
  hub: PackedImage[];
  /** "ID NAME" of the images that a registry has -> their digest there. */
  readonly pushed: Map<string, string>;
  /** What happened lately, for `docker events`. */
  readonly events: DockerEvent[] = [];
  /** Checks of the health of the running containers. */
  readonly checks = new Map<string, HealthCheck>();
  /** Files of the containers used since the page opened. */
  readonly files = new Map<string, MountedFileSystem>();
  /** Steps of the builds since the page opened, by what they were made from. */
  readonly buildCache = new Map<string, CachedStep>();
  /** Folders of RUN --mount=type=cache, by their id. */
  readonly buildMounts = new Map<string, VirtualFileSystem>();
  /** Containers waiting to be started again (--restart). */
  readonly restarts = new Map<string, ReturnType<typeof setTimeout>>();
  /** Main process of each running container. */
  readonly processes = new Map<string, ContainerProcess>();
  /** What a container can reach, when that is not decided by Docker's networks (a node of Kubernetes). */
  declare network?: (containerId: string) => ContainerNetwork;

  constructor(data?: Partial<DockerEngineData>) {
    this.containers = data?.containers ?? [];
    this.images = data?.images ?? [];
    this.volumes = data?.volumes ?? [];
    this.host = data?.host ?? createDockerHost();
    this.contents = data?.contents ?? {};
    this.logins = data?.logins ?? {};
    this.hub = data?.hub ?? [];
    this.pushed = new Map(Object.entries(data?.digests ?? {}));
    // Saves from before networks existed get the built-in ones.
    const nets = data?.networks ?? [];
    const missing = builtinNetworks().filter((b) => !nets.some((n) => n.name === b.name));
    this.networks = [...missing, ...nets];
  }

  setContainers(next: DockerContainer[]): void {
    this.containers = next;
  }

  update(id: string, patch: Partial<DockerContainer>): void {
    this.containers = this.containers.map((c) => (c.id === id ? { ...c, ...patch } : c));
  }

  /** Volumes made for a container without a name of their own. */
  removeAnonymousVolumes(c: DockerContainer): void {
    const names = (c.mounts ?? []).map((m) => m.split(":")[0]).filter((n) => /^[0-9a-f]{64}$/.test(n));
    this.volumes = this.volumes.filter((v) => !names.includes(v.name));
    names.forEach((n) => removeVolumeFiles(this, n));
  }

  setImages(next: DockerImage[]): void {
    this.images = next;
  }

  serialize(): string {
    const used = new Set([...this.images.map((i) => i.id), ...this.containers.map((c) => c.imageId)]);
    return JSON.stringify({
      containers: this.containers.map((c) => ({ ...c, changes: changesOf(this, c), logs: c.logs?.slice(-SAVED_LOGS) })),
      images: this.images,
      volumes: this.volumes,
      networks: this.networks,
      host: this.host.save(),
      contents: Object.fromEntries(Object.entries(this.contents).filter(([id]) => used.has(id))),
      logins: this.logins,
      hub: this.hub,
      digests: Object.fromEntries(this.pushed),
    });
  }

  static deserialize(json: string): DockerEngine {
    try {
      const parsed = JSON.parse(json);
      if (Array.isArray(parsed.containers) && Array.isArray(parsed.images)) {
        const engine = new DockerEngine({ ...parsed, host: parsed.host && VirtualFileSystem.load(parsed.host) });
        // Older saves kept what `docker save` wrote apart from the files.
        for (const [file, images] of Object.entries<DockerImage[]>(parsed.archives ?? {})) {
          engine.host.writeFile(`${APP_DIR}/${file.replace(/\W*\//g, "")}`, packImages(images));
        }
        return engine;
      }
    } catch {
      /* fall through to a fresh engine */
    }
    return new DockerEngine();
  }
}
