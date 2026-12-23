/**
 * Archives and compressed files for a file system that only stores strings.
 *
 * An archive is a normal file whose content starts with the magic bytes of the
 * real format, so `file` can tell what it is and `cat` prints gibberish, as it
 * would on a real machine. What follows is the packed data. The size a real
 * tool would have produced travels in the header: base64 is bigger than what it
 * encodes, and an archive larger than its files would teach the wrong thing.
 */

export type ArchiveKind = "gzip" | "tar" | "zip";

export interface ArchiveEntry {
  /** Path inside the archive, without a leading "/". Directories end in "/". */
  path: string;
  content?: string;
  permissions: string;
  owner: string;
  group: string;
  /** ISO time. */
  modified: string;
}

const MAGIC: Record<ArchiveKind, string> = {
  gzip: "\u001f\u008b\u0008",
  tar: "ustar\u0000",
  zip: "PK\u0003\u0004",
};

/** Bytes the text takes in UTF-8. */
const utf8Length = (text: string) => new TextEncoder().encode(text).length;

const encode = (text: string) =>
  btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(""));

const decode = (packed: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(packed), (c) => c.charCodeAt(0)));

const seal = (kind: ArchiveKind, payload: string, size: number) =>
  `${MAGIC[kind]}${size.toString(36)}\u0000${encode(payload)}`;

/** Which format a file's content is in, or null for anything else. */
export const archiveKind = (content: string): ArchiveKind | null =>
  (Object.keys(MAGIC) as ArchiveKind[]).find((k) => content.startsWith(MAGIC[k])) ?? null;

const open = (kind: ArchiveKind, content: string): { size: number; payload: string } | null => {
  if (!content.startsWith(MAGIC[kind])) return null;
  const rest = content.slice(MAGIC[kind].length);
  const sep = rest.indexOf("\u0000");
  if (sep === -1) return null;
  try {
    return { size: parseInt(rest.slice(0, sep), 36), payload: decode(rest.slice(sep + 1)) };
  } catch {
    return null;
  }
};

/** Size in bytes a file with this content has on disk. */
export const contentSize = (content: string): number => {
  const kind = archiveKind(content);
  return (kind && open(kind, content)?.size) || utf8Length(content);
};

/** Text shrinks to a bit under half; tiny files grow, as they do with real gzip. */
const deflated = (bytes: number) => Math.round(bytes < 100 ? bytes : 60 + bytes * 0.42);

export const gzip = (content: string) => seal("gzip", content, 24 + deflated(contentSize(content)));
export const gunzip = (content: string): string | null => open("gzip", content)?.payload ?? null;

const parseEntries = (payload: string | undefined): ArchiveEntry[] | null =>
  payload === undefined ? null : (JSON.parse(payload) as ArchiveEntry[]);

/** @param size what the contents weigh, when that is not what they hold here (a Docker image). */
export const packTar = (entries: ArchiveEntry[], size?: number) => {
  // A 512-byte header per entry, contents padded to 512, the whole to 10 KiB.
  const bytes = size ?? entries.reduce((n, e) => n + 512 + Math.ceil(contentSize(e.content ?? "") / 512) * 512, 1024);
  return seal("tar", JSON.stringify(entries), Math.ceil(bytes / 10240) * 10240);
};
export const unpackTar = (content: string) => parseEntries(open("tar", content)?.payload);

export const packZip = (entries: ArchiveEntry[]) =>
  seal("zip", JSON.stringify(entries), entries.reduce((n, e) => n + 130 + deflated(contentSize(e.content ?? "")), 22));
export const unpackZip = (content: string) => parseEntries(open("zip", content)?.payload);
