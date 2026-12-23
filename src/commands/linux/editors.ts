import { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import { hasScreen, show, sizeOf } from "@/lib/screen/frame";
import { Nano } from "@/lib/screen/nano";
import { Vim, VimFile } from "@/lib/screen/vim";
import type { ShellSession } from "@/lib/ShellSession";
import { err, note } from "./util";

/** The files of a session, with the errors as vim words them. */
const filesOf = (session: ShellSession): VimFile => ({
  read: (path) => {
    const file = session.readForRedirect(path);
    return "error" in file ? null : file.content;
  },
  save: (path, content) => (session.createFile(path, content) ? null : /directory/.test(session.problem) && /No such/.test(session.problem) ? `E212: Can't open file for writing: ${session.problem}` : `"${path}" E212: Can't open file for writing: ${session.problem}`),
});

/**
 * Open a file in the pane until the user leaves the editor. Returns its exit
 * status. Other commands use it too: `git commit`, `kubectl edit`.
 * `plain` leaves out the page where vim says who it is; `view` is for reading only.
 */
export function* openEditor(session: ShellSession, name: "vim" | "nano", path: string, line?: number, { plain = false, view = false } = {}): Running {
  const files = filesOf(session);
  const content = path ? files.read(path) : null;
  const readonly = content !== null && (view || !session.can(path, "w"));
  const editor = new (name === "nano" ? Nano : Vim)(path, content, files, readonly, line);
  if (plain) editor.key("\x1b");
  while (editor.closed === undefined) {
    const { rows, columns } = sizeOf(session);
    const key = yield* show(editor.frame(rows, columns));
    if (key !== null) editor.key(key);
  }
  return editor.closed;
}

/** The editor $GIT_EDITOR, $VISUAL or $EDITOR ask for: nano unless they say vim. */
export const chosenEditor = (session: ShellSession, ...names: (string | undefined)[]): "vim" | "nano" => {
  const wanted = [...names, session.envVars.VISUAL, session.envVars.EDITOR].find(Boolean) ?? "nano";
  return /\bn?vim?\b/.test(wanted) ? "vim" : "nano";
};

const editor = (name: "vim" | "nano", description: string, plain = false): Command => ({
  name,
  description,
  execute: () => [err(`${name}: the output is not a terminal`)],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const path = args.find((a) => !/^[-+]/.test(a)) ?? "";
    const line = args.find((a) => /^\+\d+$/.test(a));
    if (args.includes("--version")) {
      io.write([err(name === "vim" ? "VIM - Vi IMproved 9.1" : " GNU nano, version 7.2")].map((l) => ({ ...l, type: "output" as const })));
      return;
    }
    const windows = name === "vim" && args.find((a) => /^-[dDoOp]\d*$/.test(a));
    if (windows) {
      io.write([note(`(vim ${windows} shows several files side by side, which is not simulated here: open them one at a time, or compare them with diff)`)]);
      return 1;
    }
    if (io.in !== null || !hasScreen(io)) {
      io.write([err(`${name}: the output is not a terminal`)]);
      return 1;
    }
    const file = path ? session.readForRedirect(path) : { content: "" };
    if ("error" in file && file.error !== "No such file or directory") {
      io.write([err(name === "nano" && file.error === "Is a directory" ? `nano: "${path}" is a directory` : `${name}: ${path}: ${file.error}`)]);
      return 1;
    }
    return yield* openEditor(session, name, path, line && Number(line.slice(1)), { plain, view: name === "vim" && args.includes("-R") });
  },
});

export const vim = editor("vim", "Edit a file with vim");
/** Another vi, which does not say that it is vim. */
export const plainVi = editor("vim", "Edit a file with vi", true);
export const nano = editor("nano", "Edit a file with nano");
