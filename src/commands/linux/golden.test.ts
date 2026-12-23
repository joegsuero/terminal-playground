import { describe, expect, it } from "vitest";
import type { LiveStep } from "@/lib/repl";
import { ShellSession } from "@/lib/ShellSession";
import { HOME, VirtualFileSystem } from "@/lib/vfs";

interface Recorded {
  files: Record<string, string>;
  cases: { script: string; output: string; status: number }[];
}

/**
 * Each case is a script with the output and status that bash 5.2 and the real
 * programs gave it, errors included. A file per subject, in __fixtures__.
 */
const recorded = import.meta.glob<Recorded>("./__fixtures__/*.json", { eager: true, import: "default" });

const runScript = ({ files }: Recorded, script: string) => {
  const sh = new ShellSession(new VirtualFileSystem());
  sh.vfs.mkdir(`${HOME}/w`, true);
  for (const [name, content] of Object.entries({ ...files, "case.sh": script + "\n" })) {
    sh.vfs.mkdir(`${HOME}/w/${name}`.replace(/\/[^/]*$/, ""), true);
    sh.vfs.writeFile(`${HOME}/w/${name}`, content);
  }
  sh.execute("cd w");
  const first = sh.execute("bash case.sh < /dev/null");
  const lines = [...first.lines];
  let { code } = first;
  for (let step: Partial<LiveStep> = first; first.stream && !step.done; code = step.code) {
    step = first.stream.tick();
    lines.push(...step.lines!);
  }
  return { output: lines.map((l) => l.content + (l.partial ? "" : "\n")).join(""), status: code };
};

for (const [path, file] of Object.entries(recorded)) {
  describe(`${path.replace(/.*\/|\.json$/g, "")}: the same as the real programs`, () => {
    it.each(file.cases.map((c) => [c.script, c] as const))("%s", (_, c) => {
      expect(runScript(file, c.script)).toEqual({ output: c.output, status: c.status });
    });
  });
}
