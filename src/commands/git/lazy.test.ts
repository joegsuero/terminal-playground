import { describe, expect, it, vi } from "vitest";
import type { LiveStep } from "@/lib/repl";

/** A page where nobody has used git yet: every module is new. */
const fresh = async () => {
  vi.resetModules();
  const { ShellSession } = await import("@/lib/ShellSession");
  const { VirtualFileSystem } = await import("@/lib/vfs");
  return new ShellSession(new VirtualFileSystem());
};

const run = async (sh: Awaited<ReturnType<typeof fresh>>, line: string) => {
  const first = sh.execute(line);
  const lines = [...first.lines];
  for (let step: Partial<LiveStep> = first; first.stream && !step.done; ) {
    await new Promise((r) => setTimeout(r, 5));
    step = first.stream.tick();
    lines.push(...(step.lines ?? []));
  }
  return lines.map((l) => l.content).join("\n");
};

describe("git arrives when someone uses it", () => {
  it("the first line that needs it waits, also inside a pipe or $( )", async () => {
    const sh = await fresh();
    expect(await run(sh, "git init -q demo && cd demo && git status -s | wc -l")).toBe("0");
    expect(await run(await fresh(), 'echo "$(git --version)"')).toBe("git version 2.43.0");
  });

  it("its manual waits too", async () => {
    expect(await run(await fresh(), "man git-rebase | head -3")).toContain("GIT-REBASE(1)");
  });

  it("Tab and the prompt do without it until it is here", async () => {
    const sh = await fresh();
    expect(await run(sh, "__git_ps1; echo end")).toBe("end");
    sh.complete("git swi");
    await vi.waitFor(() => expect(JSON.stringify(sh.complete("git swi"))).toContain("switch"));
  });
});
