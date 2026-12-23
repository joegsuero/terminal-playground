import { Command } from "@/types/types";
import { archiveKind } from "@/lib/archive";
import { isZeros } from "@/lib/bytes";
import { deviceNumbers } from "@/lib/devices";
import { BINARY } from "@/lib/vfs";
import { CommandFs, err, out, parseFlags } from "./util";

const describe = (content: string): string => {
  if (content === "") return "empty";
  if (content.startsWith(BINARY)) return "ELF 64-bit LSB pie executable, x86-64, version 1 (SYSV), dynamically linked, interpreter /lib64/ld-linux-x86-64.so.2, for GNU/Linux 3.2.0, stripped";
  const kind = archiveKind(content);
  if (kind === "gzip") return "gzip compressed data, from Unix";
  if (kind === "bzip2") return "bzip2 compressed data, block size = 900k";
  if (kind === "xz") return "XZ compressed data, checksum CRC64";
  if (kind === "tar") return "POSIX tar archive (GNU)";
  if (kind === "zip") return "Zip archive data, at least v1.0 to extract";
  // eslint-disable-next-line no-control-regex
  if (isZeros(content) || /\u0000|(?<![\ud800-\udbff])[\udc80-\udcff]/.test(content)) return "data";
  const shebang = content.match(/^#!\s*(\S*\/)?(env\s+)?(\S+)/);
  if (shebang) {
    const name = shebang[3];
    return name === "bash" ? "Bourne-Again shell script, ASCII text executable" : name === "sh" ? "POSIX shell script, ASCII text executable" : `${name} script, ASCII text executable`;
  }
  if (/^\s*<!doctype html|^\s*<html/i.test(content)) return "HTML document, ASCII text";
  if (/^\s*[[{]/.test(content)) {
    try {
      JSON.parse(content);
      return "JSON text data";
    } catch {
      /* just text that starts with a bracket */
    }
  }
  // eslint-disable-next-line no-control-regex
  return (/[^\x00-\x7f]/.test(content) ? "Unicode text, UTF-8 text" : "ASCII text") + (/\r\n/.test(content) ? ", with CRLF line terminators" : content.includes("\n") ? "" : ", with no line terminators");
};

export const file: Command = {
  name: "file",
  description: "Determine file type",
  execute: (args, session) => {
    const fs = session as CommandFs;
    const f = parseFlags(args, { bool: "bLh", long: ["brief", "dereference", "no-dereference"] });
    const names = f.operands;
    const follow = f.has("L", "dereference");
    const usage = "Usage: file [-bLh] file ...";
    if (f.unknown) return [err(`file: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\n${usage}`)];
    if (names.length === 0) return [err(usage)];
    const width = Math.max(...names.map((n) => n.length)) + 1;
    return names.map((name) => {
      const link = fs.getEntry(name);
      const item = fs.getFile(name);
      const what = link?.type === "link" && !(follow && item) ? `${item ? "" : "broken "}symbolic link to ${link.target}` : !item ? `cannot open \`${name}' (${fs.whyMissing(name)})` : item.type === "directory" ? (item.permissions.endsWith("t") ? "sticky, directory" : "directory") : item.device ? `${item.permissions[0] === "b" ? "block" : "character"} special (${deviceNumbers(item.device).replace(", ", "/")})` : !fs.can(name, "r") ? "regular file, no read permission" : describe(item.content ?? "");
      return out(f.has("b", "brief") ? what : `${`${name}:`.padEnd(width)} ${what}`);
    });
  },
};
