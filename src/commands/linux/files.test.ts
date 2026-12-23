import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";
import { lineToAnsi } from "@/lib/ansi";

let sh: ShellSession;
beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");
/** What the pane shows, without colours. */
const screen = (cmd: string) =>
  // eslint-disable-next-line no-control-regex
  sh.execute(cmd).lines.map((l) => lineToAnsi(l).replace(/\x1b\[[0-9;]*m/g, "")).join("\n");
const failed = (cmd: string) => sh.execute(cmd).lines.some((l) => l.type === "error" && !l.info);

describe("ls", () => {
  it("fits the names in columns", () => {
    run("mkdir d; touch d/{aa,b,cccc,dd,e}");
    sh.size.columns = 14;
    expect(screen("ls d")).toBe("aa  cccc  e\nb   dd");
    sh.size.columns = 80;
    expect(screen("ls d")).toBe("aa  b  cccc  dd  e");
  });

  it("prints one row on screen and one name per line into a pipe", () => {
    expect(screen("ls")).toBe("Documents  Downloads  notes.md  projects  welcome.txt");
    expect(run("ls | wc -l").trim()).toBe("5");
    expect(run("ls | grep txt")).toBe("welcome.txt");
    expect(run("ls | head -2")).toBe("Documents\nDownloads");
    // The shell creates list.txt before ls runs, so it lists itself too.
    run("ls > list.txt");
    expect(run("grep -c . list.txt")).toBe("6");
  });

  it("-l works on a file, and says so when one of several is missing", () => {
    expect(run("ls -l welcome.txt")).toMatch(/^-rw-r--r-- 1 user user +\d+ .* welcome\.txt$/);
    const both = run("ls -l nope notes.md");
    expect(both).toContain("ls: cannot access 'nope': No such file or directory");
    expect(both).toContain("notes.md");
  });

  it("lists several operands: files first, then each directory under its name", () => {
    expect(screen("ls notes.md Documents projects")).toBe("notes.md\n\nDocuments:\ntodo.txt\n\nprojects:");
  });

  it("-R walks down, -d shows the directory itself, -A hides . and ..", () => {
    run("mkdir -p a/b && touch a/b/c .hidden");
    expect(screen("ls -R a")).toBe("a:\nb\n\na/b:\nc");
    expect(run("ls -d Documents")).toBe("Documents");
    expect(run("ls -A").split("\n")).toContain(".hidden");
    expect(run("ls -A").split("\n")).not.toContain("..");
    expect(run("ls -a").split("\n").slice(0, 2)).toEqual([".", ".."]);
  });

  it("rejects a flag it does not know", () => {
    expect(run("ls -z")).toContain("ls: invalid option -- 'z'");
  });
});

describe("tree", () => {
  beforeEach(() => void run("mkdir -p t/src/lib t/.git t/dist; touch t/src/a.ts t/src/lib/b.ts t/README.md t/dist/a.js; chmod +x t/dist/a.js"));

  it("goes down as far as asked and leaves out what is asked", () => {
    expect(run("tree -L 1 t")).toBe("t\n├── dist\n├── README.md\n└── src\n\n2 directories, 1 file");
    expect(run("tree -I 'dist|lib' --noreport t")).toBe("t\n├── README.md\n└── src\n    └── a.ts");
    expect(run("tree -d --noreport -a t")).toBe("t\n├── .git\n├── dist\n└── src\n    └── lib");
    expect(run("tree -P '*.js' -F --dirsfirst --noreport -i t")).toBe("t\ndist/\na.js*\nsrc/\nlib/");
  });

  it("says no to what it does not know", () => expect(run("tree -Q; tree -L 0 t")).toMatch(/^tree: Invalid argument -`Q'\.\n[^]*\ntree: Invalid level, must be greater than 0\.$/));
});

describe("chmod", () => {
  const mode = (f: string) => run(`ls -ld ${f}`).split(" ")[0];

  it("sets numeric and symbolic modes without printing anything", () => {
    expect(run("chmod 755 notes.md")).toBe("");
    expect(mode("notes.md")).toBe("-rwxr-xr-x");
    run("chmod go-rx,u-x notes.md");
    expect(mode("notes.md")).toBe("-rw-------");
    run("chmod +x notes.md");
    expect(mode("notes.md")).toBe("-rwx--x--x");
    run("chmod a=r notes.md");
    expect(mode("notes.md")).toBe("-r--r--r--");
  });

  it("-R reaches everything inside, and +X only marks directories", () => {
    run("chmod -R go-rwx Documents");
    expect(mode("Documents")).toBe("drwx------");
    expect(mode("Documents/todo.txt")).toBe("-rw-------");
    run("chmod -R a+X Documents");
    expect(mode("Documents")).toBe("drwx--x--x");
    expect(mode("Documents/todo.txt")).toBe("-rw-------");
  });

  it("reports a bad mode and a missing file", () => {
    expect(run("chmod 999 notes.md")).toContain("chmod: invalid mode: ‘999’");
    expect(run("chmod 644 nope")).toContain("cannot access 'nope'");
  });

  it("survives a save and a reload", () => {
    run("chmod 700 notes.md");
    sh = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()));
    expect(mode("notes.md")).toBe("-rwx------");
  });
});

describe("archives", () => {
  it("tar packs, lists and extracts, keeping content and permissions", () => {
    run("chmod 600 Documents/todo.txt");
    expect(run("tar -czvf docs.tar.gz Documents")).toBe("Documents/\nDocuments/todo.txt");
    expect(run("tar -tf docs.tar.gz")).toBe("Documents/\nDocuments/todo.txt");
    expect(run("tar -tvf docs.tar.gz | tail -1")).toMatch(/^-rw------- user\/user +\d+ \d{4}-\d\d-\d\d \d\d:\d\d Documents\/todo.txt$/);
    run("rm -r Documents");
    expect(run("tar xzf docs.tar.gz")).toBe("");
    expect(run("cat Documents/todo.txt")).toContain("buy milk");
    expect(run("ls -l Documents/todo.txt")).toMatch(/^-rw------- /);
  });

  it("tar -C extracts elsewhere, and says when that place does not exist", () => {
    run("tar -cf a.tar notes.md && mkdir out && tar -xf a.tar -C out");
    expect(run("ls out")).toBe("notes.md");
    expect(run("tar -xf a.tar -C nowhere")).toContain("tar: nowhere: Cannot open");
  });

  it("tar complains about missing files and files that are not archives", () => {
    expect(run("tar -czf x.tgz nope")).toContain("tar: nope: Cannot stat");
    expect(run("tar -xf notes.md")).toContain("does not look like a tar archive");
    expect(run("tar notes.md")).toContain("You must specify one of");
  });

  it("gzip replaces the file, gunzip brings it back", () => {
    const before = run("cat notes.md");
    run("gzip notes.md");
    expect(run("ls | grep notes")).toBe("notes.md.gz");
    expect(run("file notes.md.gz")).toContain("gzip compressed data");
    run("gunzip notes.md.gz");
    expect(run("cat notes.md")).toBe(before);
  });

  it("zip needs -r for a folder's contents; unzip -l lists and unzip extracts", () => {
    run("zip -r docs.zip Documents");
    expect(run("unzip -l docs.zip")).toContain("Documents/todo.txt");
    run("rm -r Documents && unzip docs.zip");
    expect(run("cat Documents/todo.txt")).toContain("buy milk");
    run("zip flat Documents");
    expect(run("unzip -l flat.zip")).not.toContain("todo.txt");
  });

  it("an archive of repeated text is smaller than the text", () => {
    run("cat welcome.txt welcome.txt welcome.txt welcome.txt > big.txt && gzip -k big.txt");
    const size = (f: string) => Number(run(`ls -l ${f}`).split(/ +/)[4]);
    expect(size("big.txt.gz")).toBeLessThan(size("big.txt"));
  });
});

describe("curl and wget", () => {
  it("curl prints the page, saves with -o, and pipes", () => {
    expect(run("curl -s https://example.com | grep title").trim()).toBe("<title>Example Domain</title>");
    // The page exactly as it is: no line break of our own at the end.
    expect(run("curl -s example.com | wc -l")).toBe(run("curl -s -o page.html example.com; wc -l < page.html"));
    expect(run("wget -qO- example.com | wc -l")).toBe(run("wc -l < page.html"));
    run("curl -s -o page.html example.com");
    expect(run("cat page.html")).toContain("Example Domain");
    expect(run("curl -s -o /dev/null -w '%{http_code}' httpbin.org/status/404")).toBe("404");
  });

  it("curl reports hosts it cannot reach", () => {
    expect(run("curl nohost")).toBe("curl: (6) Could not resolve host: nohost");
    expect(run("curl localhost:3000")).toContain("curl: (7) Failed to connect to localhost port 3000");
  });

  it("wget keeps earlier downloads, and progress is not a failure", () => {
    expect(failed("wget http://example.com")).toBe(false);
    run("wget http://example.com");
    expect(run("ls | grep index")).toBe("index.html\nindex.html.1");
    expect(run("wget -qO- example.com | head -1")).toBe("<!DOCTYPE html>");
    expect(failed("wget http://nohost")).toBe(true);
  });
});

it("file tells formats apart", () => {
  run("echo '#!/bin/bash' > s.sh; touch empty; curl -s httpbin.org/json -o d.json");
  expect(run("file s.sh")).toContain("shell script");
  expect(run("file empty")).toBe("empty: empty");
  expect(run("file d.json")).toContain("JSON");
  expect(run("file Documents")).toContain("directory");
});
