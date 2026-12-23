/** Small tools for scripts: openssl (what needs no keys), envsubst, rename. */
import { BASES, decodeBase, encodeBase, fromBytes, toBytes, toHex } from "@/lib/bytes";
import { digest, Digest, isDigest } from "@/lib/hash";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command, TerminalLine } from "@/types/types";
import { baseName, err, filter, joinPath, lines, note, parseFlags, readSources, save, text } from "./util";

// ---- openssl --------------------------------------------------------------------------------

const TITLES: Record<string, string> = { md5: "MD5", sha1: "SHA1", sha224: "SHA2-224", sha256: "SHA2-256", sha384: "SHA2-384", sha512: "SHA2-512", blake2b: "BLAKE2B-512" };
const digestName = (name: string): Digest | null => {
  const known = name.toLowerCase().replace(/^blake2b512$/, "blake2b");
  return isDigest(known) ? known : null;
};

const hmac = (kind: Digest, key: Uint8Array, message: Uint8Array): Uint8Array => {
  const block = /^(sha384|sha512|blake2b)$/.test(kind) ? 128 : 64;
  const short = key.length > block ? digest(kind, key) : key;
  const padded = Uint8Array.from({ length: block }, (_, i) => short[i] ?? 0);
  const join = (a: Uint8Array, b: Uint8Array) => Uint8Array.from([...a, ...b]);
  return digest(kind, join(padded.map((b) => b ^ 0x5c), digest(kind, join(padded.map((b) => b ^ 0x36), message))));
};

/** Options of one dash and a whole word, as openssl has them. */
const words = (args: string[], valued: string[]) => {
  const options: Record<string, string | true> = {};
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    // After the first operand everything is one.
    const m = operands.length > 0 ? null : args[i].match(/^--?(.+)$/);
    if (!m) operands.push(args[i]);
    else options[m[1]] = valued.includes(m[1]) ? args[++i] ?? "" : true;
  }
  return { options, operands };
};

const openssl: Command = {
  name: "openssl",
  description: "Random bytes, digests and base64",
  readsKeyboard: ([sub, ...rest]) => {
    const { options, operands } = words(rest, ["in", "out", "hmac"]);
    return sub !== undefined && !["rand", "version", "help"].includes(sub) && operands.length === 0 && options.in === undefined;
  },
  execute: ([sub, ...args], fs: ShellSession, _history, stdin) => {
    const unknown = (what: string, hasHelp = true) => [err(`${sub}: Unknown option${what}${hasHelp ? `\n${sub}: Use -help for summary.` : ""}`)];
    /** Print it, or write it where -out says. */
    const give = (content: string, to: string | true | undefined): TerminalLine[] => {
      if (typeof to !== "string") return text(content);
      const problem = save(fs, to, content);
      return problem ? [err(`Can't open "${to}" for writing, ${problem}`)] : [];
    };
    if (sub === undefined || sub === "help") return lines(["Here: version, rand, dgst, md5, sha1, sha256, sha512, base64, enc -base64", "man openssl has examples."]);
    if (sub === "version") return lines(["OpenSSL 3.0.13 30 Jan 2024 (Library: OpenSSL 3.0.13 30 Jan 2024)"]);

    if (sub === "rand") {
      const { options, operands } = words(args, ["out"]);
      const bad = Object.keys(options).find((o) => !["hex", "base64", "out"].includes(o));
      if (bad) return unknown(`: -${bad}`);
      if (operands.length !== 1) return [err("rand: Use -help for summary.")];
      if (!/^\d+$/.test(operands[0]) || Number(operands[0]) > 1024 ** 2) return [err(`rand: Can't parse "${operands[0]}" as a number\nrand: Use -help for summary.`)];
      const bytes = Uint8Array.from({ length: Number(operands[0]) }, () => Math.floor(Math.random() * 256));
      const encoded = options.hex ? `${toHex(bytes)}\n` : options.base64 ? `${encodeBase(BASES.base64, bytes).match(/.{1,64}/g)?.join("\n") ?? ""}\n` : fromBytes(bytes);
      return give(encoded, options.out);
    }

    if (sub === "base64" || sub === "enc") {
      const { options, operands } = words(args, ["in", "out"]);
      const bad = Object.keys(options).find((o) => !["base64", "a", "d", "e", "A", "in", "out"].includes(o));
      if (bad) return sub === "enc" && /^(aes|des|camellia|chacha)/.test(bad) ? [err(`enc: the playground does not encrypt: only -base64 works here`)] : unknown(`: -${bad}`);
      if (sub === "enc" && !options.base64 && !options.a) return [err("enc: the playground does not encrypt: only -base64 works here")];
      if (operands.length > 0) return [err(`Extra option: "${operands[0]}"\n${sub}: Use -help for summary.`)];
      const { sources, problems } = readSources(fs, typeof options.in === "string" ? [options.in] : [], stdin, (n, why) => `Can't open "${n}" for reading, ${why}`);
      if (problems.length > 0) return problems;
      const [{ content }] = sources;
      if (options.d) return give(fromBytes(decodeBase(BASES.base64, content.replace(/\s/g, "")).bytes), options.out);
      const encoded = encodeBase(BASES.base64, toBytes(content));
      return give(options.A ? encoded : (encoded.match(/.{1,64}/g) ?? []).map((l) => `${l}\n`).join(""), options.out);
    }

    if (sub === "dgst" || digestName(sub)) {
      const { options, operands } = words(args, ["hmac", "out"]);
      const chosen = Object.keys(options).filter((o) => digestName(o));
      const bad = Object.keys(options).find((o) => !digestName(o) && !["hmac", "out", "r", "hex", "binary", "c"].includes(o));
      if (bad) return unknown(` or message digest: ${bad}`);
      const kind = digestName(chosen[0] ?? (sub === "dgst" ? "sha256" : sub))!;
      const { inOrder } = readSources(fs, operands, stdin, (n, why) => `${n}: ${why}`);
      const result = inOrder((s) => {
        const bytes = toBytes(s.content);
        const value = typeof options.hmac === "string" ? hmac(kind, toBytes(options.hmac), bytes) : digest(kind, bytes);
        if (options.binary) return text(fromBytes(value));
        const name = s.name === "-" ? "stdin" : s.name;
        const hex = options.c ? toHex(value).match(/../g)!.join(":") : toHex(value);
        return lines([options.r ? `${hex} *${name}` : `${TITLES[kind]}(${name})= ${hex}`]);
      });
      if (typeof options.out !== "string") return result;
      return [...result.filter((l) => l.type === "error"), ...give(result.filter((l) => l.type !== "error").map((l) => l.content + (l.raw ? "" : "\n")).join(""), options.out)];
    }

    if (["req", "x509", "genrsa", "rsa", "genpkey", "pkey", "s_client", "passwd", "ecparam", "ca", "pkcs12", "verify", "dhparam"].includes(sub)) return [err(`openssl ${sub} is not available in the playground`), note("It has rand, dgst, md5, sha1, sha256, sha512 and base64: what needs no keys.")];
    return [err(`Invalid command '${sub}'; type "help" for a list.`)];
  },
};

// ---- envsubst -----------------------------------------------------------------------------------

const envsubst: Command = {
  ...filter("envsubst", "Put the values of the environment into a text", { bool: "vV", long: ["variables"] }, (f, fs, stdin) => {
    const names = (template: string) => [...template.matchAll(/\$(?:\{(\w+)\}|(\w+))/g)].map((m) => m[1] ?? m[2]).filter((n) => /^[a-zA-Z_]/.test(n));
    if (f.has("v", "variables")) return lines(names(f.operands[0] ?? ""));
    // With a list, only those variables change.
    const only = f.operands[0] === undefined ? null : new Set(names(f.operands[0]));
    return text((stdin ?? "").replace(/\$(?:\{([a-zA-Z_]\w*)\}|([a-zA-Z_]\w*))/g, (whole, a, b) => (only && !only.has(a ?? b) ? whole : fs.envVars[a ?? b] ?? "")));
  }),
  readsKeyboard: () => true,
};

// ---- rename -------------------------------------------------------------------------------------

/** The replacement of a Perl s///: $1, \1, and \U...\E to change the case. */
const replacement = (template: string, groups: string[]): string => {
  const filled = template.replace(/\\(\d)|\$(?:\{(\d+|&)\}|(\d+|&))/g, (_, a, b, c) => groups[Number((a ?? b ?? c).replace("&", "0"))] ?? "");
  return filled
    .replace(/\\([UL])([^]*?)(\\E|$)/g, (_, kind, words) => (kind === "U" ? words.toUpperCase() : words.toLowerCase()))
    .replace(/\\([ul])([^])/g, (_, kind, c) => (kind === "u" ? c.toUpperCase() : c.toLowerCase()))
    .replace(/\\([^\w])/g, "$1");
};

/** What a Perl expression does to a name, or why it cannot be read. */
const change = (code: string): ((name: string) => string) | string => {
  const steps: ((name: string) => string)[] = [];
  for (const part of code.split(/;\s*(?=s\W|y\W|tr\W|$)/).map((p) => p.trim()).filter(Boolean)) {
    const m = part.match(/^(s|y|tr)([^\w\s{(])((?:\\[^]|(?!\2)[^\\])*)\2((?:\\[^]|(?!\2)[^\\])*)\2([gixe]*)$/) ?? part.match(/^(s|y|tr)()\{((?:\\[^]|[^\\}])*)\}\s*\{((?:\\[^]|[^\\}])*)\}([gixe]*)$/);
    if (!m) return `syntax error at (user-supplied code), near "${part}"`;
    const [, kind, , from, to, flags] = m;
    if (kind === "s") {
      if (flags.includes("e")) return "the playground does not run code in a replacement (s///e)";
      let regex: RegExp;
      try {
        regex = new RegExp(from, flags.replace(/[xe]/g, ""));
      } catch {
        return `Unmatched ( or [ in regex; marked by <-- HERE in m/${from} <-- HERE / at (user-supplied code).`;
      }
      steps.push((name) => name.replace(regex, (...found) => replacement(to, found.filter((x) => typeof x === "string" || x === undefined).slice(0, -1).map((x) => x ?? ""))));
    } else {
      const expand = (set: string) => set.replace(/(.)-(.)/g, (_, a: string, b: string) => Array.from({ length: Math.max(0, b.charCodeAt(0) - a.charCodeAt(0) + 1) }, (_x, i) => String.fromCharCode(a.charCodeAt(0) + i)).join(""));
      const [left, right] = [[...expand(from)], [...expand(to)]];
      steps.push((name) => [...name].map((c) => (left.includes(c) ? right[left.indexOf(c)] ?? right[right.length - 1] ?? c : c)).join(""));
    }
  }
  return (name) => steps.reduce((n, step) => step(n), name);
};

const rename: Command = {
  name: "rename",
  description: "Rename many files with a pattern",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "vnfd", value: "e", long: ["verbose", "no-act", "force", "nono", "filename", "nopath"] });
    if (f.unknown) return [err(`Unknown option: ${f.unknown.replace(/^--/, "")}\nUsage:\n    rename [ -h|-m|-V ] [ -v ] [ -0 ] [ -n ] [ -f ] [ -d ] [ -e|-E\n    perlexpr]*|perlexpr [ files ]`)];
    const [code, ...files] = f.get("e") === undefined ? f.operands : [f.all("e").join(";"), ...f.operands];
    if (code === undefined) return [err("Usage:\n    rename [ -h|-m|-V ] [ -v ] [ -0 ] [ -n ] [ -f ] [ -d ] [ -e|-E\n    perlexpr]*|perlexpr [ files ]")];
    const how = change(code);
    if (typeof how === "string") return [err(how)];
    return files.flatMap((file) => {
      const next = f.has("d", "filename", "nopath") && file.includes("/") ? joinPath(file.replace(/\/[^/]*$/, ""), how(baseName(file))) : how(file);
      if (next === file) return [];
      if (!fs.pathExists(file)) return [err(`Can't rename ${file} ${next}: ${fs.whyMissing(file)}`)];
      if (fs.pathExists(next) && !f.has("f", "force")) return [err(`${file} not renamed: ${next} already exists`)];
      if (f.has("n", "no-act", "nono")) return lines([`rename(${file}, ${next})`]);
      if (!fs.moveItem(file, next)) return [err(`Can't rename ${file} ${next}: ${fs.problem}`)];
      return f.has("v", "verbose") ? lines([`${file} renamed as ${next}`]) : [];
    });
  },
};

export const scripting: Record<string, Command> = { openssl, envsubst, rename };
