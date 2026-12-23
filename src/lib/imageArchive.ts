/** Images as the tar archives `docker save` writes and `docker load` reads. */
import type { DockerImage } from "@/types/types";
import type { ImageContent } from "./DockerEngine";
import { packTar, unpackTar } from "./archive";

const UNITS: Record<string, number> = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9 };

/** "187MB" -> bytes. */
export const parseSize = (size: string): number => {
  const m = /^([\d.]+)\s*([kMG]?B)$/.exec(size);
  return m ? Math.round(parseFloat(m[1]) * UNITS[m[2]]) : 0;
};

const isNamed = (i: DockerImage) => i.repository !== "<none>";

/** An image as it travels: with what is in it. */
export type PackedImage = DockerImage & { content?: ImageContent };

export const packImages = (images: DockerImage[], contentOf: (id: string) => ImageContent | undefined = () => undefined): string => {
  const meta = { permissions: "-rw-r--r--", owner: "root", group: "root", modified: new Date().toISOString() };
  const byId = [...new Map(images.map((i) => [i.id, i])).values()];
  const configOf = (id: string) => `${id.replace("sha256:", "")}.json`;
  const manifest = byId.map((image) => ({
    Config: configOf(image.id),
    RepoTags: images.filter((i) => i.id === image.id && isNamed(i)).map((i) => `${i.repository}:${i.tag}`),
  }));
  return packTar(
    [
      ...byId.map((image) => ({ path: configOf(image.id), content: JSON.stringify({ ...image, content: contentOf(image.id) }), ...meta })),
      { path: "manifest.json", content: JSON.stringify(manifest), ...meta },
    ],
    byId.reduce((n, i) => n + parseSize(i.size), 0)
  );
};

/** The images in an archive, one per name; null if `docker save` did not make it. */
export const unpackImages = (content: string): PackedImage[] | null => {
  const files = new Map(unpackTar(content)?.map((e) => [e.path, e.content ?? ""]));
  const manifest = files.get("manifest.json");
  if (manifest === undefined) return null;
  return (JSON.parse(manifest) as { Config: string; RepoTags: string[] }[]).flatMap(({ Config, RepoTags }) => {
    const image = JSON.parse(files.get(Config)!) as PackedImage;
    const names = RepoTags.map((ref) => ({ repository: ref.slice(0, ref.lastIndexOf(":")), tag: ref.slice(ref.lastIndexOf(":") + 1) }));
    return names.length > 0 ? names.map((n) => ({ ...image, ...n })) : [{ ...image, repository: "<none>", tag: "<none>" }];
  });
};
