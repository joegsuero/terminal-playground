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
import { APP_DIR, createDockerHost } from "./dockerHost";
import { packImages } from "./imageArchive";
import { VirtualFileSystem } from "./vfs";

export interface DockerVolume {
  name: string;
  driver: string;
  createdAt: string;
}

export interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  createdAt: string;
  /** bridge, host and none: always present, cannot be removed. */
  builtin?: boolean;
}

export interface DockerEngineData {
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
  /** The files of the computer Docker runs on. */
  host: VirtualFileSystem;
}

const BOOT = "2026-01-01T00:00:00.000Z";

export const builtinNetworks = (): DockerNetwork[] => [
  { id: "8d1f0b6e47a2c93155e0b7d2a1f9c8e43b6d05a7e2c1f98b4d3a6e0c7b25f914", name: "bridge", driver: "bridge", createdAt: BOOT, builtin: true },
  { id: "f3a92c71d0e8b45a6c1d9e2f7b38a04c5e6d1f2a9b0c7e83d4f5a6b1c2e9d0f7", name: "host", driver: "host", createdAt: BOOT, builtin: true },
  { id: "5b7e0d94a1c3f2e86d0b9a7c4e1f3d2a8b6c5e0f9d7a3b1c2e4f6a8d0c9b7e15", name: "none", driver: "null", createdAt: BOOT, builtin: true },
];

export class DockerEngine implements DockerEngineData {
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
  readonly host: VirtualFileSystem;

  constructor(data?: Partial<DockerEngineData>) {
    this.containers = data?.containers ?? [];
    this.images = data?.images ?? [];
    this.volumes = data?.volumes ?? [];
    this.host = data?.host ?? createDockerHost();
    // Saves from before networks existed get the built-in ones.
    const nets = data?.networks ?? [];
    const missing = builtinNetworks().filter((b) => !nets.some((n) => n.name === b.name));
    this.networks = [...missing, ...nets];
  }

  setContainers(next: DockerContainer[]): void {
    this.containers = next;
  }

  setImages(next: DockerImage[]): void {
    this.images = next;
  }

  serialize(): string {
    return JSON.stringify({
      containers: this.containers,
      images: this.images,
      volumes: this.volumes,
      networks: this.networks,
      host: this.host.save(),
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
