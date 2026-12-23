/** For the tests: a computer with Docker, and what its commands print. */
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";
import { isNote } from "@/lib/process";
import type { ExecResult } from "@/lib/repl";

export interface Answer {
  /** Standard output, and what servers print. */
  out: string;
  /** Errors. */
  err: string;
  /** Standard error that is no failure: progress, warnings. */
  info: string;
  /** Asides of the simulator. */
  note: string;
  code: number;
}

export const answerOf = ({ lines, code }: Pick<ExecResult, "lines" | "code">): Answer => {
  const text = (keep: (l: (typeof lines)[number]) => boolean) => lines.filter(keep).map((l) => l.content).join("\n");
  return {
    out: text((l) => l.type === "output" && !isNote(l)),
    err: text((l) => l.type === "error" && !l.info),
    info: text((l) => l.type === "error" && !!l.info),
    note: text(isNote),
    code,
  };
};

export const dockerShell = (engine = new DockerEngine()) => {
  const s = new DockerSession(engine);
  return {
    s,
    run: (line: string): Answer => answerOf(s.execute(line)),
    /** Run it as someone at the keyboard, who types these answers. */
    type: (line: string, ...answers: (string | null)[]): Answer => {
      s.size = { columns: 100, rows: 30 };
      const first = s.execute(line);
      const lines = [...first.lines];
      let code = first.code;
      for (const a of answers) {
        const next = first.stream!.tick(a);
        lines.push(...next.lines);
        code = next.code ?? code;
      }
      s.size = {};
      return answerOf({ lines, code });
    },
    /** What `docker inspect` says at a place of an object. */
    inspect: (path: string, name: string) => answerOf(s.execute(`docker inspect -f '{{json ${path}}}' ${name}`)).out,
    write: (path: string, ...lines: string[]) => s.vfs.writeFile(s.resolvePath(path), lines.map((l) => `${l}\n`).join("")),
  };
};
