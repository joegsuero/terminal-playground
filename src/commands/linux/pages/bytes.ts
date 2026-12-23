/** Manual pages: checksums, encodings, dumps and compressed files. */
import type { Manual } from "../manual";

const digest = (name: string): Manual => ({
  synopsis: `${name} [OPTION]... [FILE]...`,
  options: [["-c, --check", "read the checksums from the files and verify them"], ["--tag", "print the name of the algorithm too"], ["--quiet", "with -c, print only what fails"], ["--status", "with -c, print nothing: the exit status says it"], ["--ignore-missing", "with -c, skip files that are not there"], ["-w, --warn", "with -c, say which lines are wrong"], ["--strict", "with -c, fail if a line is wrong"], ["-b, --binary", "mark the name with *"]],
  examples: [[`${name} *.txt > SUMS`, "keep the checksums of some files"], [`${name} -c SUMS`, "later, see whether they changed"], [`echo -n secret | ${name}`, "the checksum of a text"]],
});

const base = (name: string): Manual => ({
  synopsis: `${name} [OPTION]... [FILE]`,
  options: [["-d, --decode", "turn it back into what it was"], ["-w N, --wrap=N", "N characters per line (76); 0 for a single line"], ["-i, --ignore-garbage", "with -d, skip characters that do not belong"]],
  examples: [[`echo -n 'user:pass' | ${name}`, "encode a text"], [`echo aGVsbG8K | ${name} -d`, "decode it"], [`${name} -w0 photo.png`, "on one line, to paste in a config file"]],
});

const squeezer = (name: string, suffix: string): Manual => ({
  synopsis: `${name} [OPTION]... [FILE]...`,
  options: [["-k, --keep", "keep the original file"], ["-d, --decompress", "the opposite"], ["-c, --stdout", "write to the screen or a pipe, and keep the file"], ["-f, --force", "overwrite"], ["-v, --verbose", "say how much it shrank"], ["-t, --test", "check that a file is fine"], ...(suffix === ".bz2" ? [] : ([["-l, --list", "sizes before and after"]] as [string, string][])), ["-1 ... -9", "faster, or smaller (sizes here are an estimate)"]],
  examples: [[`${name} -k notes.md`, `makes notes.md${suffix}`], [`${name} -d notes.md${suffix}`, "and back"]],
});
const opener = (name: string, suffix: string): Manual => ({ synopsis: `${name} [-k] [-c] [-f] [-v] FILE${suffix}...`, options: [["-k", "keep the compressed file"], ["-c", "write to the screen or a pipe"], ["-f", "overwrite"], ["-v", "say what is done"]], examples: [[`${name} notes.md${suffix}`, "get notes.md back"]] });
const reader = (name: string, suffix: string): Manual => ({ synopsis: `${name} FILE${suffix}...`, examples: [[`${name} log${suffix} | tail -5`, "read it without decompressing the file"]] });

export const bytesPages: Record<string, Manual> = {
  md5sum: digest("md5sum"),
  sha1sum: digest("sha1sum"),
  sha224sum: digest("sha224sum"),
  sha256sum: digest("sha256sum"),
  sha384sum: digest("sha384sum"),
  sha512sum: digest("sha512sum"),
  b2sum: digest("b2sum"),
  cksum: { synopsis: "cksum [-a ALGORITHM] [FILE]...", options: [["-a NAME, --algorithm=NAME", "md5, sha1, sha256, blake2b... in place of the CRC"], ["--untagged", "with -a, the format of sha256sum"], ["-c, --check", "verify a list"]], examples: [["cksum notes.md", "checksum, size and name"]] },
  base64: base("base64"),
  base32: base("base32"),
  xxd: {
    synopsis: "xxd [OPTION]... [FILE [OUTPUT]]",
    options: [["-p", "only the digits, with no positions"], ["-r", "the opposite: hexadecimal into bytes"], ["-b", "binary digits"], ["-i", "as an array of C"], ["-c N", "bytes per line"], ["-g N", "bytes per group"], ["-l N", "stop after N bytes"], ["-s N", "start at byte N"], ["-u", "capital letters"]],
    examples: [["xxd notes.md | head", "what is really in a file"], ["echo 68656c6c6f0a | xxd -r -p", "hexadecimal into text"], ["xxd f | sed 's/6865/4845/' | xxd -r > g", "change some bytes"]],
  },
  od: {
    synopsis: "od [OPTION]... [FILE]...",
    options: [["-c", "as characters, with \\n and \\t"], ["-t x1", "one byte at a time, in hexadecimal (also d1, u1, o1, x2, c, a)"], ["-A x|d|o|n", "positions in hexadecimal, decimal, octal or none"], ["-N N", "stop after N bytes"], ["-j N", "skip N bytes"], ["-w N", "bytes per line"], ["-v", "show repeated lines too"]],
    examples: [["od -c file.txt", "find tabs and odd characters"], ["od -An -tx1 file.bin", "just the bytes"]],
  },
  hexdump: { synopsis: "hexdump [-C] [-n N] [-s N] [-v] [FILE]...", options: [["-C", "bytes and how they look, side by side"], ["-n N", "stop after N bytes"], ["-s N", "skip N bytes"], ["-v", "show repeated lines too"], ["-c", "as characters"]], examples: [["hexdump -C file.bin | head", "look inside a file"]] },
  hd: { synopsis: "hd [-n N] [-s N] [FILE]...", examples: [["hd file.bin", "the same as hexdump -C"]] },
  strings: { synopsis: "strings [-n N] [-t d|x|o] [FILE]...", options: [["-n N", "at least N characters (4)"], ["-t d", "where each one is"], ["-f", "the name of the file before each"]], examples: [["strings program | grep -i version", "find words in a program"]] },
  cmp: { synopsis: "cmp [OPTION]... FILE1 [FILE2]", options: [["-s", "print nothing: the exit status says it"], ["-l", "every byte that differs"], ["-b", "show the bytes"], ["-n N", "compare only N bytes"], ["-i N", "skip N bytes first"]], examples: [["cmp a.bin b.bin && echo same", "are they the same?"]] },
  dos2unix: { synopsis: "dos2unix [-q] [FILE]...", options: [["-q", "say nothing"]], examples: [["dos2unix script.sh", "fix a script written on Windows"]] },
  unix2dos: { synopsis: "unix2dos [-q] [FILE]...", options: [["-q", "say nothing"]], examples: [["unix2dos notes.txt", "for a program that wants Windows lines"]] },
  gzip: squeezer("gzip", ".gz"),
  bzip2: squeezer("bzip2", ".bz2"),
  xz: squeezer("xz", ".xz"),
  gunzip: opener("gunzip", ".gz"),
  bunzip2: opener("bunzip2", ".bz2"),
  unxz: opener("unxz", ".xz"),
  zcat: reader("zcat", ".gz"),
  bzcat: reader("bzcat", ".bz2"),
  xzcat: reader("xzcat", ".xz"),
  zless: { synopsis: "zless FILE.gz", examples: [["zless log.gz", "read it a screen at a time"]] },
  zgrep: { synopsis: "zgrep [OPTION]... PATTERN FILE.gz...", options: [["-i", "ignore upper and lower case"], ["-c", "count the lines"], ["-n", "show line numbers"]], examples: [["zgrep -i error old.log.gz", "search a log that was put away"]] },
};
