/** ssh-keygen: pairs of keys, and their fingerprints. */
import { BASES, encodeBase, decodeBase, toBytes } from "@/lib/bytes";
import { digest, hexDigest } from "@/lib/hash";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { err, lines, parseFlags, save } from "./util";

const random = (size: number) => Uint8Array.from({ length: size }, () => Math.floor(Math.random() * 256));
const base64 = (bytes: Uint8Array) => encodeBase(BASES.base64, bytes);
/** A field of a key: its length in four bytes, then what it holds. */
const field = (bytes: Uint8Array | string): number[] => {
  const b = typeof bytes === "string" ? toBytes(bytes) : bytes;
  return [(b.length >>> 24) & 255, (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255, ...b];
};

const KINDS: Record<string, { name: string; title: string; bits: number; blob: (bits: number) => number[] }> = {
  ed25519: { name: "ssh-ed25519", title: "ED25519", bits: 256, blob: () => [...field("ssh-ed25519"), ...field(random(32))] },
  // The first bit is set and the last one too: a number of that many bits, and odd.
  rsa: { name: "ssh-rsa", title: "RSA", bits: 3072, blob: (bits) => [...field("ssh-rsa"), ...field(Uint8Array.from([1, 0, 1])), ...field(Uint8Array.from([0, 128, ...random(bits / 8 - 2), 1]))] },
  ecdsa: { name: "ecdsa-sha2-nistp256", title: "ECDSA", bits: 256, blob: () => [...field("ecdsa-sha2-nistp256"), ...field("nistp256"), ...field(Uint8Array.from([4, ...random(64)]))] },
};

/** SHA256:..., what ssh shows of a key. */
export const fingerprint = (blob: Uint8Array) => `SHA256:${base64(digest("sha256", blob)).replace(/=+$/, "")}`;

/** The picture of a key: a bishop walks over a board, and each square shows how often it passed. */
const picture = (hash: Uint8Array, title: string, bits: number): string[] => {
  const [width, height] = [17, 9];
  const board = Array.from({ length: height }, () => new Array<number>(width).fill(0));
  let [x, y] = [8, 4];
  for (const byte of hash) for (let i = 0; i < 4; i++) {
    const step = (byte >> (2 * i)) & 3;
    x = Math.max(0, Math.min(width - 1, x + (step & 1 ? 1 : -1)));
    y = Math.max(0, Math.min(height - 1, y + (step & 2 ? 1 : -1)));
    board[y][x]++;
  }
  const signs = " .o+=*BOX@%&#/^";
  const rows = board.map((row, r) => row.map((n, c) => (r === 4 && c === 8 ? "S" : r === y && c === x ? "E" : signs[Math.min(n, signs.length - 1)])).join(""));
  const frame = (words: string) => {
    const left = Math.floor((width - words.length) / 2);
    return `+${"-".repeat(left)}${words}${"-".repeat(width - words.length - left)}+`;
  };
  return [frame(`[${title}${title === "ED25519" || title === "RSA" ? ` ${bits}` : ""}]`), ...rows.map((r) => `|${r}|`), frame("[SHA256]")];
};

const publicKey = (content: string) => {
  const m = content.trim().match(/^(ssh-\w+|ecdsa-\S+) (\S+)(?: (.*))?$/);
  const kind = m && Object.values(KINDS).find((k) => k.name === m[1]);
  if (!m || !kind) return null;
  const blob = decodeBase(BASES.base64, m[2]).bytes;
  return { blob, comment: m[3] ?? "no comment", kind, bits: kind.title === "RSA" ? (blob.length - 23) * 8 : kind.bits };
};

export const sshKeygen: Command = {
  name: "ssh-keygen",
  description: "Make a pair of keys for ssh",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    const fail = (message: string) => {
      io.write([err(message)]);
      return 1;
    };
    // -N "" is an option with an empty value.
    const empty = args.findIndex((a, i) => a === "" && args[i - 1] === "-N");
    const f = parseFlags(empty > 0 ? [...args.slice(0, empty - 1), ...args.slice(empty + 1)] : args, { bool: "qlvyeapA", value: "tbfNCREmP" });
    if (f.unknown) return fail(`unknown option -- ${f.unknown}\nusage: ssh-keygen [-q] [-a rounds] [-b bits] [-C comment] [-f output_keyfile]\n                  [-m format] [-N new_passphrase] [-O option]\n                  [-t dsa | ecdsa | ecdsa-sk | ed25519 | ed25519-sk | rsa]`);
    const home = `${session.user.home}/.ssh`;
    const hash = f.get("E") ?? "sha256";

    if (f.has("l")) {
      const name = f.get("f") ?? ["ed25519", "ecdsa", "rsa"].map((k) => `${home}/id_${k}`).find((p) => session.pathExists(`${p}.pub`)) ?? `${home}/id_rsa`;
      const file = session.readForRedirect(session.pathExists(`${name}.pub`) ? `${name}.pub` : name);
      if ("error" in file) return fail(`ssh-keygen: ${name}: ${file.error}`);
      const key = publicKey(file.content);
      if (!key) return fail(`ssh-keygen: ${name} is not a public key file.`);
      io.write(lines([`${key.bits} ${hash === "md5" ? `MD5:${hexDigest("md5", key.blob).match(/../g)!.join(":")}` : fingerprint(key.blob)} ${key.comment} (${key.kind.title})`, ...(f.has("v") ? picture(digest("sha256", key.blob), key.kind.title, key.bits) : [])]));
      return 0;
    }
    if (f.get("R") !== undefined) {
      const path = `${home}/known_hosts`;
      const file = session.readForRedirect(path);
      if ("error" in file) return fail(`Cannot stat ${path}: ${file.error}`);
      const kept = file.content.split("\n").filter((l) => !l.split(" ")[0].split(",").includes(f.get("R")!));
      if (kept.length === file.content.split("\n").length) return fail(`Host ${f.get("R")} not found in ${path}`);
      save(session, `${path}.old`, file.content);
      save(session, path, kept.join("\n"));
      io.write(lines([`# Host ${f.get("R")} found: line 1`, `${path} updated.`, `Original contents retained as ${path}.old`]));
      return 0;
    }
    if (f.has("y") || f.has("e") || f.has("p")) return fail("ssh-keygen: the playground only makes keys (-t, -b, -C, -f, -N) and reads them (-l)");

    const type = f.get("t") ?? "rsa";
    const kind = Object.hasOwn(KINDS, type) ? KINDS[type] : undefined;
    if (!kind) return fail(`unknown key type ${type}`);
    const bits = type === "rsa" ? Number(f.get("b") ?? kind.bits) : kind.bits;
    if (!Number.isInteger(bits)) return fail(`Bits has bad value ${f.get("b")} (invalid)`);
    if (bits < 1024 || bits > 16_384) if (type === "rsa") return fail(bits < 1024 ? "Invalid RSA key length: minimum is 1024 bits" : "key bits exceeds maximum 16384");
    const quiet = f.has("q");
    const say = (...list: string[]) => !quiet && io.write(lines(list));
    say(`Generating public/private ${type} key pair.`);
    const asks = session.interactive && !io.in;
    const standard = `${home}/id_${type}`;
    let path = f.get("f");
    if (path === undefined) path = (asks ? (yield { ask: { prompt: `Enter file in which to save the key (${standard}): ` } })?.trim() : "") || standard;
    if (session.pathExists(path)) {
      const answer = asks ? yield { ask: { prompt: `${path} already exists.\nOverwrite (y/n)? ` } } : null;
      if (!/^y/i.test(answer ?? "")) return 1;
    }
    let secret = empty > 0 ? "" : f.get("N");
    if (secret === undefined && asks) for (;;) {
      const first: string = (yield { ask: { prompt: "Enter passphrase (empty for no passphrase): ", secret: true } }) ?? "";
      const again: string = (yield { ask: { prompt: "Enter same passphrase again: ", secret: true } }) ?? "";
      secret = first;
      if (first === again) break;
      say("Passphrases do not match.  Try again.");
    }
    if (secret && secret.length < 5) return fail("Saving key \"" + path + "\" failed: passphrase is too short (minimum five characters)");

    const folder = path.includes("/") ? path.replace(/\/[^/]*$/, "") || "/" : ".";
    if (!session.pathExists(folder) && folder === home) {
      session.createDirectory(home);
      session.setPermissions(home, "drwx------");
      say(`Created directory '${home}'.`);
    }
    const comment = f.get("C") ?? `${session.user.name}@${session.envVars.HOSTNAME}`;
    const blob = Uint8Array.from(kind.blob(bits));
    const size = { ed25519: 260, ecdsa: 380, rsa: Math.round(bits * 0.6) }[type]!;
    const inside = base64(Uint8Array.from([...toBytes("openssh-key-v1\0"), ...field(secret ? "aes256-ctr" : "none"), ...field(secret ? "bcrypt" : "none"), ...field(secret ? random(24) : ""), 0, 0, 0, 1, ...field(blob), ...random(size)]));
    const problem = save(session, path, `-----BEGIN OPENSSH PRIVATE KEY-----\n${inside.match(/.{1,70}/g)!.join("\n")}\n-----END OPENSSH PRIVATE KEY-----\n`) ?? save(session, `${path}.pub`, `${kind.name} ${base64(blob)} ${comment}\n`);
    if (problem) return fail(`Saving key "${path}" failed: ${problem}`);
    session.setPermissions(path, "-rw-------");
    say(`Your identification has been saved in ${path}`, `Your public key has been saved in ${path}.pub`, "The key fingerprint is:", `${fingerprint(blob)} ${comment}`, "The key's randomart image is:", ...picture(digest("sha256", blob), kind.title, bits));
    return 0;
  },
};
