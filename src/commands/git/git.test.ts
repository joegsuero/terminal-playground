import { beforeEach, describe, expect, it } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";
import { createGitHost } from "@/lib/git/host";
import { ReadlineShell } from "@/lib/ReadlineShell";
import type { ReplSession } from "@/lib/repl";
import { ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";
import { optionWords, parseArgs } from "./options";
import { similar, subs } from "./subs";

// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");

/** Run a line to its end, whatever it waits for. */
const finish = (sh: ReplSession, line: string): string => {
  const first = sh.execute(line);
  const lines = [...first.lines];
  for (let i = 0, done = false; first.stream && !done && i < 1000; i++) {
    const step = first.stream.tick();
    lines.push(...step.lines);
    done = step.done;
  }
  return lines.map((l) => l.content + (l.partial ? "" : "\n")).join("");
};

const NAMED = "git config --global user.name Ada; git config --global user.email ada@example.com";
let sh: ShellSession;
/** Run lines as a script does, with no pane to write to, and return what the last one wrote. */
const quiet = (...lines: string[]) => {
  sh.interactive = false;
  const outputs = lines.map((l) => finish(sh, l));
  sh.interactive = true;
  return outputs.pop()!;
};

beforeEach(() => {
  sh = new ShellSession(createGitHost());
  quiet(NAMED);
});

/** A pane one types in, and what is on it since the last key. */
const paneOf = (session: ShellSession) => {
  let press: (data: string) => void = () => {};
  let screen = "";
  session.size = { columns: 80, rows: 24 };
  const terminal = { write: (t: string) => void (screen += t), focus() {}, onData: (fn: (d: string) => void) => ((press = fn), { dispose() {} }) };
  new ReadlineShell(terminal as unknown as Terminal, session, { onExit() {}, onUpdate() {}, onCommand() {} }).start(false);
  return {
    keys: (...keys: string[]) => {
      screen = "";
      keys.forEach((k) => press(k));
      return screen;
    },
    type: (line: string) => {
      screen = "";
      for (const c of line) press(c);
      screen = "";
      press("\r");
      return screen;
    },
  };
};

describe("in a pane", () => {
  beforeEach(() => void quiet("git init -q r", "cd r", "echo one > a", "git add a"));

  it("commits with the message written in nano", () => {
    const pane = paneOf(sh);
    expect(plain(pane.type("git commit"))).toContain("# Please enter the commit message for your changes.");
    expect(plain(pane.keys(..."Hello there", "\x18", "y", "\r"))).toContain("] Hello there");
    expect(quiet("git log --format=%s")).toBe("Hello there\n");
  });

  it("does not commit when the message is left empty", () => {
    const pane = paneOf(sh);
    pane.type("git commit");
    expect(plain(pane.keys("\x18"))).toContain("Aborting commit due to empty commit message.");
    expect(quiet("git log 2>&1")).toContain("does not have any commits yet");
  });

  it("opens the list of a rebase in the editor", () => {
    quiet("git commit -qm A", "git commit -q --allow-empty -m B", "git commit -q --allow-empty -m C");
    const pane = paneOf(sh);
    const list = plain(pane.type("git rebase -i HEAD~2"));
    expect(list).toMatch(/pick [0-9a-f]{7} B/);
    // Ctrl+K takes the first line out.
    expect(plain(pane.keys("\x0b", "\x18", "y", "\r"))).toContain("Successfully rebased and updated refs/heads/main.");
    expect(quiet("git log --format=%s")).toBe("C\nA\n");
  });

  it("shows colours there and nowhere else", () => {
    quiet("git commit -qm A", "echo two >> a");
    const pane = paneOf(sh);
    expect(pane.type("git diff")).toContain("\x1b[32m+\x1b[m\x1b[32mtwo\x1b[m");
    expect(pane.type("git status -s")).toContain("\x1b[31mM\x1b[m");
    expect(plain(pane.type("git log --oneline"))).toContain("(HEAD -> main) A");
    expect(quiet("git diff > d; cat d")).not.toContain("\x1b");
    expect(quiet("git log --oneline | cat")).not.toContain("HEAD");
    expect(quiet("git diff --color=always | cat")).toContain("\x1b[32m+");
    quiet("git config color.ui false");
    expect(pane.type("git diff")).not.toContain("\x1b[32m+");
  });

  it("pages what does not fit, and only that", () => {
    quiet("git commit -qm A", "for i in $(seq 1 12); do git commit -q --allow-empty -m $i; done");
    const pane = paneOf(sh);
    expect(plain(pane.type("git log"))).toMatch(/:$/);
    expect(plain(pane.keys("q"))).toContain("$ ");
    expect(plain(pane.type("git log --oneline"))).toMatch(/A\n.*\$ $/);
    expect(plain(pane.type("git --no-pager log"))).toMatch(/ {4}A\n.*\$ $/);
  });
});

describe("remotes that look like the real ones", () => {
  it("clones the ready-made repositories, which are always the same", () => {
    expect(quiet("git clone https://github.com/octo-learn/recipe-book.git")).toBe("Cloning into 'recipe-book'...\n");
    expect(quiet("cd recipe-book", "git log --oneline -1")).toBe("2a872f8 Ignore the notes of each cook\n");
    expect(quiet("git branch -r")).toBe("  origin/HEAD -> origin/main\n  origin/desserts\n  origin/main\n  origin/spicy\n");
    expect(quiet("git fsck")).toBe("");
  });

  it("has a branch that conflicts, and one that does not", () => {
    quiet("git clone -q https://github.com/octo-learn/recipe-book.git", "cd recipe-book");
    expect(quiet("git merge origin/spicy")).toContain("CONFLICT (content): Merge conflict in recipes/tortilla.md");
    expect(quiet("git merge --abort", "git merge -q --no-edit origin/desserts")).toBe("");
  });

  it("takes ssh addresses, and what is pushed is there for the next clone", () => {
    quiet("git clone -q git@github.com:octo-learn/hello-world.git one", "cd one", "echo hey > new", "git add new", "git commit -qm New", "git push -q");
    expect(quiet("cd ~", "git clone -q ssh://git@github.com/octo-learn/hello-world two", "cat two/new")).toBe("hey\n");
  });

  it("shows the progress in a pane", () => {
    const screen = plain(paneOf(sh).type("git clone https://github.com/octo-learn/hello-world.git"));
    expect(screen).toContain("remote: Enumerating objects: ");
    expect(screen).toMatch(/Receiving objects: 100% \(\d+\/\d+\).*, done\./);
  });

  it("says what git says when there is nothing at the other end", () => {
    expect(quiet("git clone https://github.com/nobody/nothing.git")).toBe("Cloning into 'nothing'...\nremote: Repository not found.\nfatal: repository 'https://github.com/nobody/nothing.git/' not found\n(the network is simulated: you can clone https://github.com/octo-learn/recipe-book.git and https://github.com/octo-learn/hello-world.git, and push to https://github.com/user/my-project.git)\n");
    expect(quiet("git clone https://no.such.host/x.git")).toContain("Could not resolve host: no.such.host");
    expect(quiet("git clone git@github.com:nobody/nothing.git")).toContain("fatal: Could not read from remote repository.");
    expect(quiet("ls")).toBe("projects\n");
  });
});

describe("whose files they are", () => {
  it("asks who you are before the first commit", () => {
    quiet("rm ~/.gitconfig", "git init -q r", "cd r");
    expect(quiet("git commit --allow-empty -m x")).toContain("*** Please tell me who you are.");
    expect(sh.lastExit).toBe(128);
  });

  it("does not read the repository of someone else until it is told to", () => {
    quiet("git init -q r", "cd r", "git commit -q --allow-empty -m A", "sudo chown -R root:root .");
    expect(quiet("git status")).toContain("fatal: detected dubious ownership in repository at '/home/user/r'");
    quiet("git config --global --add safe.directory /home/user/r");
    expect(quiet("git log --format=%s")).toBe("A\n");
    expect(quiet("git commit --allow-empty -m B")).toBe("fatal: Unable to create '/home/user/r/.git/index.lock': Permission denied\n");
  });

  it("names the first branch as /etc/gitconfig says, and explains itself without it", () => {
    expect(quiet("git init -q a", "cat a/.git/HEAD")).toBe("ref: refs/heads/main\n");
    quiet("sudo rm /etc/gitconfig");
    expect(quiet("git init b")).toContain("hint: Using 'master' as the name for the initial branch.");
  });
});

describe("git in a container", () => {
  it("is there once it is installed", () => {
    const host = new DockerSession(new DockerEngine());
    finish(host, "docker run -d --name box debian sleep 1000");
    expect(finish(host, "docker exec box git --version")).toContain("not found");
    finish(host, 'docker exec box sh -c "apt-get update && apt-get install -y git"');
    expect(finish(host, 'docker exec box sh -c "git init -q -b main /r && cd /r && git status | head -1"')).toBe("On branch main\n");
  });
});

describe("Tab", () => {
  const tab = (line: string) => sh.complete(line).options;
  beforeEach(() => void quiet("git clone -q https://github.com/octo-learn/recipe-book.git", "cd recipe-book", "echo x >> README.md", "echo y > new.txt", "mkdir -p 'my dir'", "touch 'my dir/f'", "git branch topic"));

  it("offers commands, aliases and options", () => {
    quiet("git config alias.stats 'log --stat'");
    expect(tab("git sta")).toEqual(["stash", "stats", "status"]);
    expect(tab("git commit --am")).toEqual(["--amend"]);
    expect(tab("git log --date=i")).toEqual(["--date=iso", "--date=iso-strict"]);
    expect(tab("git stash po")).toEqual(["pop"]);
  });

  it("offers branches, tags and remotes where they go", () => {
    expect(tab("git switch ")).toEqual(["desserts", "main", "spicy", "topic"]);
    expect(tab("git branch -d ")).toEqual(["main", "topic"]);
    expect(tab("git merge origin/s")).toEqual(["origin/spicy"]);
    expect(tab("git log main..to")).toEqual(["main..topic"]);
    expect(tab("git tag -d ")).toEqual(["v1.0"]);
    expect(tab("git push ")).toEqual(["origin"]);
    expect(tab("git push origin to")).toEqual(["topic"]);
    expect(tab("git show v1.0:recipes/p")).toEqual(["v1.0:recipes/pancakes.md"]);
  });

  it("offers only the files a command has something to do with", () => {
    expect(tab("git add ")).toEqual(["README.md", "my\\ dir/", "new.txt"]);
    expect(tab("git restore ")).toEqual(["README.md"]);
    expect(tab("git restore --staged ")).toEqual([]);
    quiet("git add new.txt", "cd recipes");
    expect(tab("git restore --staged ")).toEqual(["../new.txt"]);
    expect(tab("git rm to")).toEqual(["tortilla.md"]);
  });

  it("works outside a repository", () => {
    quiet("cd ~");
    expect(tab("git ini")).toEqual(["init"]);
    expect(tab("git add ")).toEqual(["projects/", "recipe-book/"]);
    expect(tab("man git-reb")).toEqual(["git-rebase"]);
    expect(tab("git help reb")).toEqual(["rebase"]);
  });
});

describe("the prompt", () => {
  const prompt = () => plain(sh.prompt());
  it("has the branch only when it is asked to", () => {
    quiet("git init -q r", "cd r");
    expect(prompt()).toBe("user@linux-playground:~/r$ ");
    sh = new ShellSession(sh.vfs, { gitPrompt: true });
    expect(prompt()).toBe("user@linux-playground:~$ ");
    quiet("cd r");
    expect(prompt()).toBe("user@linux-playground:~/r (main)$ ");
  });

  it("says what is half done, as the real __git_ps1", () => {
    quiet("git init -q r", "cd r", "echo 1 > a", "git add a", "git commit -qm A", "git switch -qc b", "echo 2 > a", "git commit -qam B", "git switch -q main", "echo 3 > a", "git commit -qam C");
    const state = () => quiet("__git_ps1 '%s'");
    quiet("git merge b");
    expect(state()).toBe("main|MERGING");
    quiet("git merge --abort", "git rebase b");
    expect(state()).toBe("main|REBASE 1/1");
    quiet("git rebase --abort", "git switch -q --detach");
    expect(state()).toMatch(/^\([0-9a-f]{7}\.\.\.\)$/);
    quiet("git tag here", "GIT_PS1_SHOWDIRTYSTATE=1", "echo 4 > a");
    expect(state()).toBe("(here) *");
  });
});

describe("help", () => {
  it("has a page for every command", () => {
    for (const sub of Object.values(subs)) {
      expect(sub.about, sub.name).toMatch(/^[A-Z]/);
      expect(quiet(`git help ${sub.name}`), sub.name).toContain(`git-${sub.name} - ${sub.about}`);
      expect(quiet(`git ${sub.name} -h`), sub.name).toMatch(/^usage: git /);
    }
  });

  it("is the same from man", () => {
    expect(quiet("man git-rebase")).toBe(quiet("git help rebase"));
    expect(quiet("man git rebase")).toBe(quiet("git rebase --help"));
    expect(quiet("man git")).toContain("git help COMMAND");
    expect(quiet("git help git")).toContain("These are common Git commands used in various situations:");
    expect(quiet("man git-nothing")).toBe("No manual entry for git-nothing\n");
  });

  it("guesses what was meant", () => {
    expect(similar("comit")).toEqual(["commit"]);
    expect(quiet("git psuh")).toBe("git: 'psuh' is not a git command. See 'git --help'.\n\nThe most similar command is\n\tpush\n");
  });

  it("says so when it is not here", () => {
    expect(quiet("git send-email")).toContain("git send-email is not simulated here");
    expect(sh.lastExit).not.toBe(0);
    quiet("git init -q r", "cd r");
    expect(quiet("git submodule add x")).toContain("not simulated");
    expect(sh.lastExit).not.toBe(0);
  });
});

describe("options", () => {
  const rules = { usage: ["git x"], options: [["-v, --[no-]verbose", ""], ["-m, --message <text>", ""], ["--color[=<when>]", ""], ["--column", ""]] as [string, string][] };
  const parse = (...words: string[]) => parseArgs(words, rules);

  it("are read in every way git takes them", () => {
    expect(parse("-vmhi", "file").text("message")).toBe("hi");
    expect(parse("--message=hi").text("message")).toBe("hi");
    expect(parse("--mess", "hi").text("message")).toBe("hi");
    expect(parse("--no-verbose").no("verbose")).toBe(true);
    expect(parse("--color", "x").rest).toEqual(["x"]);
    expect(parse("a", "--", "-v")).toMatchObject({ rest: ["a"], after: ["-v"] });
  });

  it("are refused when they are wrong", () => {
    expect(() => parse("--nope")).toThrow("unknown option `nope'");
    expect(() => parse("-z")).toThrow("unknown switch `z'");
    expect(() => parse("--col")).toThrow("ambiguous option: col (could be --color or --column)");
    expect(() => parse("--message")).toThrow("option `message' requires a value");
  });

  it("are offered as they are typed", () => {
    expect(optionWords(rules.options)).toEqual(["--verbose", "--message=", "--color", "--column"]);
  });
});

it("opens the systems saved before git was here", () => {
  const old = JSON.parse(new VirtualFileSystem().serialize());
  const files = old.data ?? old.files ?? old;
  if (files["/etc"]) files["/etc"] = files["/etc"].filter((f: { name: string }) => f.name !== "gitconfig");
  sh = new ShellSession(VirtualFileSystem.deserialize(JSON.stringify(old)));
  expect(quiet("git init r 2>/dev/null")).toBe("Initialized empty Git repository in /home/user/r/.git/\n");
});
