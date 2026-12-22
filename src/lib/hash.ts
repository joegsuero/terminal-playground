/** Digests: md5sum, the SHA family, b2sum and the CRC of cksum. */
import { toHex } from "./bytes";

/** The message with the padding of the MD5 and SHA family, in blocks of `size`. */
const padded = (bytes: Uint8Array, size: 64 | 128, little = false): DataView => {
  const lengthBytes = size / 8;
  const total = Math.ceil((bytes.length + 1 + lengthBytes) / size) * size;
  const all = new Uint8Array(total);
  all.set(bytes);
  all[bytes.length] = 0x80;
  const view = new DataView(all.buffer);
  view.setBigUint64(little ? total - lengthBytes : total - 8, BigInt(bytes.length) * 8n, little);
  return view;
};

const left = (x: number, n: number) => (x << n) | (x >>> (32 - n));
const right = (x: number, n: number) => (x >>> n) | (x << (32 - n));
const words = (list: number[] | Int32Array | Uint32Array, little = false) => {
  const view = new DataView(new ArrayBuffer(list.length * 4));
  list.forEach((w: number, i: number) => view.setUint32(i * 4, w >>> 0, little));
  return new Uint8Array(view.buffer);
};

const SINES = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
const TURNS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

const md5 = (bytes: Uint8Array): Uint8Array => {
  const view = padded(bytes, 64, true);
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let at = 0; at < view.byteLength; at += 64) {
    let [a, b, c, d] = h;
    for (let i = 0; i < 64; i++) {
      const round = i >> 4;
      const f = round === 0 ? (b & c) | (~b & d) : round === 1 ? (d & b) | (~d & c) : round === 2 ? b ^ c ^ d : c ^ (b | ~d);
      const g = round === 0 ? i : round === 1 ? (5 * i + 1) % 16 : round === 2 ? (3 * i + 5) % 16 : (7 * i) % 16;
      const next = (b + left((a + f + SINES[i] + view.getInt32(at + g * 4, true)) | 0, TURNS[round * 4 + (i % 4)])) | 0;
      [a, d, c, b] = [d, c, b, next];
    }
    [a, b, c, d].forEach((x, i) => (h[i] = (h[i] + x) | 0));
  }
  return words(h, true);
};

const sha1 = (bytes: Uint8Array): Uint8Array => {
  const view = padded(bytes, 64);
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Int32Array(80);
  for (let at = 0; at < view.byteLength; at += 64) {
    for (let i = 0; i < 80; i++) w[i] = i < 16 ? view.getInt32(at + i * 4) : left(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      [a, b, c, d, e] = [(left(a, 5) + f + e + k + w[i]) | 0, a, left(b, 30), c, d];
    }
    [a, b, c, d, e].forEach((x, i) => (h[i] = (h[i] + x) | 0));
  }
  return words(h);
};

// The constants of SHA-2 are the first bits of roots of the first primes.
const PRIMES: number[] = [];
for (let n = 2; PRIMES.length < 80; n++) if (PRIMES.every((p) => n % p !== 0)) PRIMES.push(n);
/** The first 64 bits after the point of the root of n. */
const rootBits = (n: number, power: 2 | 3): bigint => {
  const target = BigInt(n) << BigInt(64 * power);
  let low = 0n;
  let high = BigInt(n) << 64n;
  while (low < high) {
    const middle = (low + high + 1n) >> 1n;
    if (middle ** BigInt(power) <= target) low = middle;
    else high = middle - 1n;
  }
  return low & 0xffffffffffffffffn;
};
const CUBES = PRIMES.map((p) => rootBits(p, 3));
const K256 = CUBES.slice(0, 64).map((k) => Number(k >> 32n) | 0);
const SQUARES = PRIMES.slice(0, 16).map((p) => rootBits(p, 2));

const sha256With = (bytes: Uint8Array, start: number[], size: number): Uint8Array => {
  const view = padded(bytes, 64);
  const h = Int32Array.from(start);
  const w = new Int32Array(64);
  for (let at = 0; at < view.byteLength; at += 64) {
    for (let i = 0; i < 64; i++) {
      if (i < 16) w[i] = view.getInt32(at + i * 4);
      else {
        const [x, y] = [w[i - 15], w[i - 2]];
        w[i] = (w[i - 16] + (right(x, 7) ^ right(x, 18) ^ (x >>> 3)) + w[i - 7] + (right(y, 17) ^ right(y, 19) ^ (y >>> 10))) | 0;
      }
    }
    let [a, b, c, d, e, f, g, i7] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (i7 + (right(e, 6) ^ right(e, 11) ^ right(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) | 0;
      const t2 = ((right(a, 2) ^ right(a, 13) ^ right(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [a, b, c, d, e, f, g, i7] = [(t1 + t2) | 0, a, b, c, (d + t1) | 0, e, f, g];
    }
    [a, b, c, d, e, f, g, i7].forEach((x, i) => (h[i] += x));
  }
  return words(h).slice(0, size);
};
const sha256 = (bytes: Uint8Array) => sha256With(bytes, SQUARES.slice(0, 8).map((s) => Number(s >> 32n)), 32);
const sha224 = (bytes: Uint8Array) => sha256With(bytes, SQUARES.slice(8).map((s) => Number(s & 0xffffffffn)), 28);

const wide = (x: bigint) => BigInt.asUintN(64, x);
const rightWide = (x: bigint, n: bigint) => (x >> n) | wide(x << (64n - n));

const sha512With = (bytes: Uint8Array, start: bigint[], size: number): Uint8Array => {
  const view = padded(bytes, 128);
  const h = [...start];
  const w = new BigUint64Array(80);
  for (let at = 0; at < view.byteLength; at += 128) {
    for (let i = 0; i < 80; i++) {
      if (i < 16) w[i] = view.getBigUint64(at + i * 8);
      else {
        const [x, y] = [w[i - 15], w[i - 2]];
        w[i] = w[i - 16] + (rightWide(x, 1n) ^ rightWide(x, 8n) ^ (x >> 7n)) + w[i - 7] + (rightWide(y, 19n) ^ rightWide(y, 61n) ^ (y >> 6n));
      }
    }
    let [a, b, c, d, e, f, g, i7] = h;
    for (let i = 0; i < 80; i++) {
      const t1 = i7 + (rightWide(e, 14n) ^ rightWide(e, 18n) ^ rightWide(e, 41n)) + ((e & f) ^ (wide(~e) & g)) + CUBES[i] + w[i];
      const t2 = (rightWide(a, 28n) ^ rightWide(a, 34n) ^ rightWide(a, 39n)) + ((a & b) ^ (a & c) ^ (b & c));
      [a, b, c, d, e, f, g, i7] = [wide(t1 + t2), a, b, c, wide(d + t1), e, f, g];
    }
    [a, b, c, d, e, f, g, i7].forEach((x, i) => (h[i] = wide(h[i] + x)));
  }
  const view2 = new DataView(new ArrayBuffer(64));
  h.forEach((x, i) => view2.setBigUint64(i * 8, x));
  return new Uint8Array(view2.buffer).slice(0, size);
};
const sha512 = (bytes: Uint8Array) => sha512With(bytes, SQUARES.slice(0, 8), 64);
const sha384 = (bytes: Uint8Array) => sha512With(bytes, SQUARES.slice(8), 48);

const SIGMA = [
  "0123456789abcdef", "ea489fd61c02b753", "b8c052fdae367194", "7931dcbe265a40f8", "905724afe1bc683d",
  "2c6a0b834d75fe19", "c51fed4a0763928b", "db7ec13950f4862a", "6fe9b308c2d714a5", "a2847615fb9e3cd0",
].map((row) => [...row].map((c) => parseInt(c, 16)));

const blake2b = (bytes: Uint8Array): Uint8Array => {
  const start = SQUARES.slice(0, 8);
  const h = [...start];
  h[0] ^= 0x01010040n;
  const blocks = Math.max(1, Math.ceil(bytes.length / 128));
  const all = new Uint8Array(blocks * 128);
  all.set(bytes);
  const view = new DataView(all.buffer);
  for (let n = 0; n < blocks; n++) {
    const last = n === blocks - 1;
    const m = Array.from({ length: 16 }, (_, i) => view.getBigUint64(n * 128 + i * 8, true));
    const v = [...h, ...start];
    v[12] ^= BigInt(last ? bytes.length : (n + 1) * 128);
    if (last) v[14] = wide(~v[14]);
    const mix = (a: number, b: number, c: number, d: number, x: bigint, y: bigint) => {
      v[a] = wide(v[a] + v[b] + x);
      v[d] = rightWide(v[d] ^ v[a], 32n);
      v[c] = wide(v[c] + v[d]);
      v[b] = rightWide(v[b] ^ v[c], 24n);
      v[a] = wide(v[a] + v[b] + y);
      v[d] = rightWide(v[d] ^ v[a], 16n);
      v[c] = wide(v[c] + v[d]);
      v[b] = rightWide(v[b] ^ v[c], 63n);
    };
    for (let round = 0; round < 12; round++) {
      const s = SIGMA[round % 10];
      for (let i = 0; i < 4; i++) mix(i, i + 4, i + 8, i + 12, m[s[i * 2]], m[s[i * 2 + 1]]);
      for (let i = 0; i < 4; i++) mix(i, ((i + 1) % 4) + 4, ((i + 2) % 4) + 8, ((i + 3) % 4) + 12, m[s[8 + i * 2]], m[s[9 + i * 2]]);
    }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  }
  const out = new DataView(new ArrayBuffer(64));
  h.forEach((x, i) => out.setBigUint64(i * 8, x, true));
  return new Uint8Array(out.buffer);
};

const DIGESTS = { md5, sha1, sha224, sha256, sha384, sha512, blake2b };
export type Digest = keyof typeof DIGESTS;
export const isDigest = (name: string): name is Digest => Object.hasOwn(DIGESTS, name);
export const digest = (name: Digest, bytes: Uint8Array): Uint8Array => DIGESTS[name](bytes);
export const hexDigest = (name: Digest, bytes: Uint8Array) => toHex(digest(name, bytes));

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n << 24;
  for (let i = 0; i < 8; i++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
  return c;
});
/** The checksum of `cksum`: the CRC of the bytes and then of their number. */
export const crc = (bytes: Uint8Array): number => {
  let c = 0;
  const add = (b: number) => (c = (c << 8) ^ CRC[((c >>> 24) ^ b) & 0xff]);
  bytes.forEach(add);
  for (let n = bytes.length; n > 0; n = Math.floor(n / 256)) add(n & 0xff);
  return ~c >>> 0;
};
