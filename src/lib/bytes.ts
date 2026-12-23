/**
 * Text and the bytes it stands for. Files hold text; a byte that is not valid
 * UTF-8 travels in it as one of the 128 code units from U+DC80 on, which no real
 * text has alone. So `xxd -r` or `openssl rand` can make any file, and reading
 * it back gives the same bytes.
 *
 * A big file of zeros (dd, truncate, fallocate) is kept as its size alone: the
 * whole system has to fit in the storage of the browser.
 */
import { ShellError } from "./process";

const ZEROS = "\u0000zeros\u0000";
/** The largest file of zeros that is worth turning into bytes. */
const LARGEST = 32 * 1024 ** 2;
/** The content of a file of that many zeros. */
export const zeros = (size: number): string => (size > 1024 ? ZEROS + size : "\u0000".repeat(size));
const zerosIn = (text: string): number | null => (text.startsWith(ZEROS) && /^\d+$/.test(text.slice(ZEROS.length)) ? Number(text.slice(ZEROS.length)) : null);
export const isZeros = (text: string) => zerosIn(text) !== null;

const LONE = /(?<![\ud800-\udbff])[\udc80-\udcff]/;
const escaped = (byte: number) => String.fromCharCode(0xdc00 + byte);

export const toBytes = (text: string): Uint8Array => {
  const size = zerosIn(text);
  if (size !== null) {
    if (size > LARGEST) throw new ShellError("a file of zeros this big is kept here only as its size, so its content cannot be read");
    return new Uint8Array(size);
  }
  if (!LONE.test(text)) return new TextEncoder().encode(text);
  const parts = text.split(/(?<![\ud800-\udbff])([\udc80-\udcff]+)/).map((part, i) =>
    i % 2 === 1 ? Uint8Array.from(part, (c) => c.charCodeAt(0) - 0xdc00) : new TextEncoder().encode(part)
  );
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
};

/** How many bytes a UTF-8 character that starts with this one takes. */
const lengthFrom = (byte: number) => (byte < 0x80 ? 1 : byte >= 0xc2 && byte < 0xe0 ? 2 : byte >= 0xe0 && byte < 0xf0 ? 3 : byte >= 0xf0 && byte < 0xf5 ? 4 : 0);

export const fromBytes = (bytes: Uint8Array | number[]): string => {
  const all = Uint8Array.from(bytes);
  if (all.length > 1024 && all.every((b) => b === 0)) return zeros(all.length);
  const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    return strict.decode(all);
  } catch {
    let text = "";
    for (let i = 0; i < all.length; ) {
      const n = lengthFrom(all[i]);
      try {
        if (n === 0) throw new Error();
        text += strict.decode(all.subarray(i, i + n));
        i += n;
      } catch {
        text += escaped(all[i++]);
      }
    }
    return text;
  }
};

/** Bytes the text takes. */
export const byteLength = (text: string) => zerosIn(text) ?? toBytes(text).length;

/** One text after another. Zeros kept as their size alone are written out, unless there is nothing else. */
export const join = (a: string, b: string): string => {
  if (a === "" || b === "") return a + b;
  const [x, y] = [zerosIn(a), zerosIn(b)];
  if (x === null && y === null) return a + b;
  if (x !== null && y !== null) return zeros(x + y);
  const [first, second] = [toBytes(a), toBytes(b)];
  const all = new Uint8Array(first.length + second.length);
  all.set(first);
  all.set(second, first.length);
  return fromBytes(all);
};

/** Part of a text, counted in bytes. */
export const sliceBytes = (text: string, from: number, to?: number): string => fromBytes(toBytes(text).slice(from, to));

/** Text put together from pieces: bytes that now make a character become it. */
export const rejoin = (text: string) => (LONE.test(text) ? fromBytes(toBytes(text)) : text);

/** The text of one byte, as it travels until `rejoin`. */
export const byteText = (byte: number) => (byte < 0x80 ? String.fromCharCode(byte) : escaped(byte));

export const toHex = (bytes: Uint8Array | number[]) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
interface Base {
  alphabet: string;
  bits: number;
  /** Characters in a whole group. */
  group: number;
}
export const BASES: Record<"base64" | "base32", Base> = {
  base64: { alphabet: BASE64, bits: 6, group: 4 },
  base32: { alphabet: BASE32, bits: 5, group: 8 },
};

export const encodeBase = ({ alphabet, bits, group }: Base, bytes: Uint8Array): string => {
  let out = "";
  let held = 0;
  let have = 0;
  for (const b of bytes) {
    held = ((held << 8) | b) & 0xffff;
    have += 8;
    while (have >= bits) out += alphabet[(held >> (have -= bits)) & ((1 << bits) - 1)];
  }
  if (have > 0) out += alphabet[(held << (bits - have)) & ((1 << bits) - 1)];
  return out.padEnd(Math.ceil(out.length / group) * group, "=");
};

/** What it stands for, and whether all of it was valid. */
export const decodeBase = ({ alphabet, bits, group }: Base, text: string): { bytes: Uint8Array; valid: boolean } => {
  const bytes: number[] = [];
  let held = 0;
  let have = 0;
  let count = 0;
  let valid = true;
  for (const c of text) {
    if (c === "\n") continue;
    const n = alphabet.indexOf(c);
    if (n < 0) {
      // Padding is the only other thing allowed, and only where a group can end.
      valid = c === "=" && [...text.replace(/\n/g, "")].slice(count).every((x) => x === "=") && text.replace(/\n/g, "").length % group === 0;
      count = 0;
      break;
    }
    count++;
    held = ((held << bits) | n) & 0xffff;
    have += bits;
    if (have >= 8) bytes.push((held >> (have -= 8)) & 0xff);
  }
  return { bytes: Uint8Array.from(bytes), valid: valid && count % group === 0 };
};
