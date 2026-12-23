/** md5sum, the SHA family, b2sum and cksum: digests of files, and checking them. */
import { byteLength, toBytes } from "@/lib/bytes";
import { crc, Digest, hexDigest } from "@/lib/hash";
import type { Command, TerminalLine } from "@/types/types";
import { err, filter, FlagSpec, linesOf, lines, named, ParsedFlags, readSources } from "./util";
import type { CommandFs } from "./util";

const FLAGS: FlagSpec = { bool: "bctwz", long: ["binary", "check", "text", "tag", "quiet", "status", "warn", "strict", "ignore-missing", "zero"] };

const HEX: Record<Digest, number> = { md5: 32, sha1: 40, sha224: 56, sha256: 64, sha384: 96, sha512: 128, blake2b: 128 };
const TAGS: Record<string, Digest> = { MD5: "md5", SHA1: "sha1", SHA224: "sha224", SHA256: "sha256", SHA384: "sha384", SHA512: "sha512", BLAKE2b: "blake2b" };
const tagOf = (kind: Digest) => Object.keys(TAGS).find((t) => TAGS[t] === kind)!;

/** "HASH  name" or "SHA256 (name) = HASH", or null when the line is neither. `kind` undefined: only the tagged form. */
const parseLine = (line: string, kind?: Digest): { kind: Digest; hash: string; name: string } | null => {
  const tagged = line.match(/^(\w+) \((.*)\) = ([0-9a-fA-F]+)$/);
  if (tagged && TAGS[tagged[1]] && (!kind || TAGS[tagged[1]] === kind)) return { kind: TAGS[tagged[1]], name: tagged[2], hash: tagged[3] };
  const plain = line.match(/^([0-9a-fA-F]+) [ *](.+)$/);
  return plain && kind && plain[1].length === HEX[kind] ? { kind, hash: plain[1], name: plain[2] } : null;
};

const check = (cmd: string, kind: Digest | undefined, f: ParsedFlags, fs: CommandFs, stdin?: string): TerminalLine[] => {
  const { sources, problems } = readSources(fs, f.operands, stdin, named(cmd));
  const result = [...problems];
  const silent = f.has("status");
  let bad = problems.length > 0;
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  for (const source of sources) {
    const list = source.name === "-" ? "'standard input'" : source.name;
    let [read, malformed, wrong, unreadable, good] = [0, 0, 0, 0, 0];
    linesOf(source.content).forEach((line, i) => {
      if (line === "" || line.startsWith("#")) return;
      const row = parseLine(line, kind);
      if (!row) {
        malformed++;
        if (f.has("w", "warn")) result.push(err(`${cmd}: ${list}: ${i + 1}: improperly formatted ${kind ? tagOf(kind) + " " : ""}checksum line`));
        return;
      }
      read++;
      const file = row.name === "-" ? { content: stdin ?? "" } : fs.readForRedirect(row.name);
      if ("error" in file) {
        if (f.has("ignore-missing") && file.error === "No such file or directory") return;
        unreadable++;
        result.push(err(`${cmd}: ${row.name}: ${file.error}`));
        if (!silent) result.push(...lines([`${row.name}: FAILED open or read`]));
        return;
      }
      const same = hexDigest(row.kind, toBytes(file.content)) === row.hash.toLowerCase();
      if (same) good++;
      else wrong++;
      if (!silent && !(same && f.has("quiet"))) result.push(...lines([`${row.name}: ${same ? "OK" : "FAILED"}`]));
    });
    if (read === 0) {
      result.push(err(`${cmd}: ${list}: no properly formatted checksum lines found`));
      bad = true;
      continue;
    }
    if (!silent) {
      if (malformed > 0) result.push({ ...err(`${cmd}: WARNING: ${malformed} ${plural(malformed, "line is", "lines are")} improperly formatted`), info: true });
      if (unreadable > 0) result.push(err(`${cmd}: WARNING: ${unreadable} listed ${plural(unreadable, "file", "files")} could not be read`));
      if (wrong > 0) result.push(err(`${cmd}: WARNING: ${wrong} computed ${plural(wrong, "checksum", "checksums")} did NOT match`));
      if (f.has("ignore-missing") && good + wrong === 0) result.push(err(`${cmd}: ${list}: no file was verified`));
    }
    if (wrong + unreadable > 0 || (f.has("strict") && malformed > 0) || (f.has("ignore-missing") && good + wrong === 0)) bad = true;
  }
  fs.status = Number(bad);
  return result;
};

const print = (cmd: string, kind: Digest, f: ParsedFlags, fs: CommandFs, stdin?: string, tagged = f.has("tag")): TerminalLine[] => {
  return readSources(fs, f.operands, stdin, named(cmd)).inOrder(({ name, content }) => {
    const hash = hexDigest(kind, toBytes(content));
    return lines([tagged ? `${tagOf(kind)} (${name}) = ${hash}` : `${hash} ${f.has("b", "binary") ? "*" : " "}${name}`]);
  });
};

const digester = (name: string, kind: Digest, label = tagOf(kind)): Command =>
  filter(name, `Compute or check ${label} checksums`, FLAGS, (f, fs, stdin) => (f.has("c", "check") ? check(name, kind, f, fs, stdin) : print(name, kind, f, fs, stdin)));

const cksum = filter("cksum", "Print the CRC checksum and the size of files", { ...FLAGS, bool: "cwz", value: "a", long: [...FLAGS.long!, "untagged"], longValue: ["algorithm"] }, (f, fs, stdin) => {
  const wanted = f.get("a", "algorithm");
  if (f.has("c", "check")) return check("cksum", undefined, f, fs, stdin);
  if (wanted !== undefined && wanted !== "crc") {
    if (!Object.values(TAGS).includes(wanted as Digest)) return [err(`cksum: invalid argument ‘${wanted}’ for ‘--algorithm’\nValid arguments are:\n  - ‘crc’\n${Object.values(TAGS).map((t) => `  - ‘${t}’`).join("\n")}\nTry 'cksum --help' for more information.`)];
    return print("cksum", wanted as Digest, f, fs, stdin, !f.has("untagged"));
  }
  return readSources(fs, f.operands, stdin, named("cksum")).inOrder(({ name, content }) => lines([`${crc(toBytes(content))} ${byteLength(content)}${name === "-" && f.operands.length === 0 ? "" : ` ${name}`}`]));
});

export const checksums: Record<string, Command> = {
  md5sum: digester("md5sum", "md5"),
  sha1sum: digester("sha1sum", "sha1"),
  sha224sum: digester("sha224sum", "sha224"),
  sha256sum: digester("sha256sum", "sha256"),
  sha384sum: digester("sha384sum", "sha384"),
  sha512sum: digester("sha512sum", "sha512"),
  b2sum: digester("b2sum", "blake2b", "BLAKE2"),
  cksum,
};
