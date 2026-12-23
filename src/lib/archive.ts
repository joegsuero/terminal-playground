/**
 * Archives and compressed files for a file system that only stores strings.
 *
 * An archive is a normal file whose content starts with the magic bytes of the
 * real format, so `file` can tell what it is and `cat` prints gibberish, as it
 * would on a real machine. What follows is the packed data. The size a real
 * tool would have produced travels in the header: base64 is bigger than what it
 * encodes, and an archive larger than its files would teach the wrong thing.
 */
import { byteLength, fromBytes, isZeros, toBytes } from "./bytes";

/** What squeezes one file. */
export type Compression = "gzip" | "bzip2" | "xz";
export type ArchiveKind = Compression | "tar" | "zip";

export interface ArchiveEntry {
  /** Path inside the archive, without a leading "/". Directories end in "/". */
  path: string;
  content?: string;
  /** Where a symbolic link points. */
  target?: string;
  permissions: string;
  owner: string;
  group: string;
  /** ISO time. */
  modified: string;
}

const MAGIC: Record<ArchiveKind, string> = {
  gzip: "\u001f\u008b\u0008",
  bzip2: "BZh91AY&SY",
  xz: "\udcfd7zXZ\u0000",
  tar: "ustar\u0000",
  zip: "PK\u0003\u0004",
};

const encode = (text: string) =>
  btoa(Array.from(isZeros(text) ? new TextEncoder().encode(text) : toBytes(text), (b) => String.fromCharCode(b)).join(""));

const decode = (packed: string) =>
  fromBytes(Uint8Array.from(atob(packed), (c) => c.charCodeAt(0)));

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
  return (kind && open(kind, content)?.size) || byteLength(content);
};

/** How far text shrinks, and what the smallest file of the format takes. */
const SHRINK: Record<Compression, { ratio: number; empty: number }> = {
  gzip: { ratio: 0.42, empty: 24 },
  bzip2: { ratio: 0.36, empty: 40 },
  xz: { ratio: 0.38, empty: 56 },
};
/** Tiny files grow, as they do with the real programs. */
const shrunk = (content: string, ratio = SHRINK.gzip.ratio) => {
  const bytes = contentSize(content);
  if (isZeros(content)) return Math.round(bytes / 1000);
  // What is packed already does not shrink again.
  const packed = archiveKind(content);
  return Math.round(bytes < 100 || (packed && packed !== "tar") ? bytes : 60 + bytes * ratio);
};

export const compress = (kind: Compression, content: string) => seal(kind, content, SHRINK[kind].empty + shrunk(content, SHRINK[kind].ratio));
/** What the file held, or null when it is not in that format. */
export const decompress = (kind: Compression, content: string): string | null => open(kind, content)?.payload ?? null;
export const gzip = (content: string) => compress("gzip", content);
export const gunzip = (content: string) => decompress("gzip", content);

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
  seal("zip", JSON.stringify(entries), entries.reduce((n, e) => n + 130 + shrunk(e.content ?? ""), 22));
export const unpackZip = (content: string) => parseEntries(open("zip", content)?.payload);
