import { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import { CommandFs, err } from "./util";

/** vim and nano take over the pane: the interface draws them. */
const editor = (name: "vim" | "nano", description: string): Command => ({
  name,
  description,
  execute: () => [err(`${name}: the output is not a terminal`)],
  *run(args: string[], fs: CommandFs, io: ProcessIO): Running<number | void> {
    const path = args.find((a) => !/^[-+]/.test(a));
    if (!path) {
      io.write([err(`${name}: give it a file to edit, for example: ${name} notes.md`)]);
      return 1;
    }
    if (io.in !== null || !io.interpreter.isLive(io)) {
      io.write([err(`${name}: the output is not a terminal`)]);
      return 1;
    }
    const file = fs.readForRedirect(path);
    if ("error" in file && file.error !== "No such file or directory") {
      io.write([err(name === "nano" && file.error === "Is a directory" ? `nano: "${path}" is a directory` : `${name}: ${path}: ${file.error}`)]);
      return 1;
    }
    // The last line break is implied: an editor does not show an empty line for it.
    const content = "error" in file ? "" : file.content.replace(/\n$/, "");
    yield { edit: { editor: name, path, content, existed: !("error" in file) } };
  },
});

export const vim = editor("vim", "Edit a file with vim");
export const nano = editor("nano", "Edit a file with nano");
