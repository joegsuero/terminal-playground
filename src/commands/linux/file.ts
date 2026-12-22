import { Command } from "@/types/types";
import { archiveKind } from "@/lib/archive";
import { CommandFs, err, out } from "./util";

const describe = (content: string): string => {
  if (content === "") return "empty";
  const kind = archiveKind(content);
  if (kind === "gzip") return "gzip compressed data, from Unix";
  if (kind === "tar") return "POSIX tar archive (GNU)";
  if (kind === "zip") return "Zip archive data, at least v1.0 to extract";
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
  return /[^\x00-\x7f]/.test(content) ? "Unicode text, UTF-8 text" : "ASCII text";
};

export const file: Command = {
  name: "file",
  description: "Determine file type",
  execute: (args, session) => {
    const fs = session as CommandFs;
    const names = args.filter((a) => !a.startsWith("-"));
    if (names.length === 0) return [err("Usage: file [-bLz] file ...")];
    const width = Math.max(...names.map((n) => n.length)) + 1;
    return names.map((name) => {
      const item = fs.getFile(name);
      const what = !item ? `cannot open \`${name}' (${fs.whyMissing(name)})` : item.type === "directory" ? "directory" : !fs.can(name, "r") ? "regular file, no read permission" : describe(item.content ?? "");
      return out(`${`${name}:`.padEnd(width)} ${what}`);
    });
  },
};
