/**
 * The other end of an https or ssh address. There is no network here: what
 * github.com/OWNER/REPO has is in the virtual files, in /srv/git, as on a
 * server of one's own. A few repositories are there from the start; they are
 * written the first time someone asks for them.
 */
import { createRepository } from "./create";
import { ROOT } from "../access";
import type { ShellSession } from "../ShellSession";
import { Files } from "./files";
import { commitBody, GitObject, hashObject, Ident, ObjectType, tagBody, TreeEntry, treeBody } from "./objects";
import { Repo } from "./repo";

export const SERVER = "/srv/git";

/** The same shell, as the server sees it: its files belong to root. */
const asServer = (session: ShellSession): ShellSession => Object.create(session, { user: { value: ROOT }, problem: { value: "", writable: true }, umask: { value: 0o022 } }) as ShellSession;

interface Step {
  branch: string;
  /** For the first commit of a branch: where it starts. */
  from?: string;
  /** Another branch, joined by this commit. */
  merge?: string;
  who: "ana" | "leo" | "mei";
  day: string;
  message: string;
  files: Record<string, string | null>;
}
interface Ready {
  steps: Step[];
  tags?: { name: string; at: string; who: Step["who"]; day: string; message: string }[];
}

const PEOPLE = { ana: ["Ana Ruiz", "ana@example.com"], leo: ["Leo Paz", "leo@example.com"], mei: ["Mei Tanaka", "mei@example.com"] };
const TORTILLA = (salt: string, extra = "") => `# Tortilla\n\nServes 4 - 40 minutes\n\n## Ingredients\n\n- 6 eggs\n- 4 potatoes\n- 1 onion\n- ${salt}\n- olive oil\n${extra}\n## Steps\n\n1. Slice the potatoes and the onion.\n2. Fry them slowly in plenty of oil.\n3. Mix them with the beaten eggs.\n4. Cook both sides in a hot pan.\n`;
const PANCAKES = "# Pancakes\n\nServes 2 - 20 minutes\n\n## Ingredients\n\n- 200 g flour\n- 2 eggs\n- 300 ml milk\n- a pinch of salt\n\n## Steps\n\n1. Whisk everything until smooth.\n2. Let the batter rest for 10 minutes.\n3. Fry small rounds in butter.\n";
const RAMEN = "# Quick ramen\n\nServes 1 - 15 minutes\n\n## Ingredients\n\n- 1 packet of noodles\n- 500 ml stock\n- 1 egg\n- spring onion\n\n## Steps\n\n1. Bring the stock to the boil.\n2. Cook the noodles for 3 minutes.\n3. Add the egg and the spring onion.\n";
const index = (...rows: [string, string][]) => `# Recipe book\n\nRecipes we cook at home. Add yours!\n\n${rows.map(([name, file]) => `- [${name}](recipes/${file}.md)\n`).join("")}`;

const READY: Record<string, Ready> = {
  "github.com/octo-learn/recipe-book": {
    steps: [
      { branch: "main", who: "ana", day: "2025-09-01T10:00", message: "Start the recipe book", files: { "README.md": index() } },
      { branch: "main", who: "ana", day: "2025-09-01T10:25", message: "Add tortilla", files: { "README.md": index(["Tortilla", "tortilla"]), "recipes/tortilla.md": TORTILLA("salt") } },
      { branch: "main", who: "leo", day: "2025-09-03T18:10", message: "Add pancakes", files: { "README.md": index(["Tortilla", "tortilla"], ["Pancakes", "pancakes"]), "recipes/pancakes.md": PANCAKES } },
      { branch: "spicy", from: "main", who: "leo", day: "2025-09-08T19:30", message: "Make the tortilla spicy", files: { "recipes/tortilla.md": TORTILLA("salt and a red chilli") } },
      { branch: "ramen", from: "main", who: "mei", day: "2025-09-09T09:15", message: "Add quick ramen", files: { "README.md": index(["Tortilla", "tortilla"], ["Pancakes", "pancakes"], ["Quick ramen", "ramen"]), "recipes/ramen.md": RAMEN } },
      { branch: "main", merge: "ramen", who: "ana", day: "2025-09-09T12:00", message: "Merge pull request #1 from mei/ramen\n\nAdd quick ramen", files: {} },
      { branch: "main", who: "ana", day: "2025-09-12T08:40", message: "Say how much salt the tortilla needs\n\nA pinch was never enough.", files: { "recipes/tortilla.md": TORTILLA("1 teaspoon of salt") } },
      { branch: "desserts", from: "main", who: "mei", day: "2025-09-15T16:05", message: "Add a shopping list for desserts", files: { "shopping/desserts.txt": "butter\ncream\ndark chocolate\nsugar\n" } },
      { branch: "main", who: "leo", day: "2025-09-20T20:20", message: "Ignore the notes of each cook", files: { ".gitignore": "*.tmp\nnotes/\n" } },
    ],
    tags: [{ name: "v1.0", at: "main", who: "ana", day: "2025-09-21T09:00", message: "First edition\n" }],
  },
  "github.com/octo-learn/hello-world": {
    steps: [
      { branch: "main", who: "mei", day: "2025-06-02T09:00", message: "First commit", files: { README: "Hello World!\n" } },
      { branch: "main", who: "ana", day: "2025-06-02T11:30", message: "Add a script that says hello", files: { "hello.sh": '#!/bin/bash\necho "Hello, ${1:-world}!"\n' } },
      { branch: "main", who: "mei", day: "2025-06-05T17:45", message: "Explain how to run it", files: { README: "Hello World!\n\nTry: bash hello.sh Ana\n" } },
    ],
  },
  /** Nothing in it yet: a place to push to. */
  "github.com/user/my-project": { steps: [] },
};

/** Write a ready-made repository on the server. */
const build = (repo: Repo, { steps, tags = [] }: Ready): void => {
  const pack = new Map<string, GitObject>();
  const put = (type: ObjectType, body: string) => {
    const oid = hashObject(type, body);
    pack.set(oid, { type, body });
    return oid;
  };
  const tree = (files: Map<string, string>): string => {
    const entries: TreeEntry[] = [];
    const dirs = new Map<string, Map<string, string>>();
    for (const [path, text] of files) {
      const at = path.indexOf("/");
      if (at === -1) entries.push({ mode: path.endsWith(".sh") ? "100755" : "100644", oid: put("blob", text), name: path });
      else dirs.set(path.slice(0, at), (dirs.get(path.slice(0, at)) ?? new Map()).set(path.slice(at + 1), text));
    }
    for (const [name, inside] of dirs) entries.push({ mode: "40000", oid: tree(inside), name });
    return put("tree", treeBody(entries));
  };
  const who = (name: Step["who"], day: string): Ident => ({ name: PEOPLE[name][0], email: PEOPLE[name][1], time: Date.parse(`${day}:00Z`) / 1000, zone: "+0000" });
  const branches = new Map<string, { oid: string; files: Map<string, string> }>();
  for (const s of steps) {
    const at = branches.get(s.branch) ?? (s.from ? branches.get(s.from) : undefined);
    const other = s.merge ? branches.get(s.merge)! : null;
    const files = new Map([...(at?.files ?? []), ...(other?.files ?? [])]);
    for (const [path, text] of Object.entries(s.files)) if (text === null) files.delete(path);
      else files.set(path, text);
    const author = who(s.who, s.day);
    const oid = put("commit", commitBody({ tree: tree(files), parents: [at?.oid, other?.oid].filter((p): p is string => p !== undefined), author, committer: author, message: `${s.message}\n` }));
    branches.set(s.branch, { oid, files });
  }
  repo.objects.writePack(pack);
  // A branch that was merged is deleted, as people do.
  const merged = new Set(steps.map((s) => s.merge));
  for (const [name, { oid }] of branches) if (!merged.has(name)) repo.refs.update(`refs/heads/${name}`, oid);
  for (const t of tags) {
    const oid = hashObject("tag", tagBody({ object: branches.get(t.at)!.oid, type: "commit", tag: t.name, tagger: who(t.who, t.day), message: t.message }));
    repo.objects.write("tag", tagBody({ object: branches.get(t.at)!.oid, type: "commit", tag: t.name, tagger: who(t.who, t.day), message: t.message }));
    repo.refs.update(`refs/tags/${t.name}`, oid);
  }
};

/** Addresses of what is there from the start, for Tab. */
export const READY_URLS = ["https://github.com/octo-learn/recipe-book.git", "https://github.com/octo-learn/hello-world.git"];

/** The one with nothing in it. */
export const EMPTY_URL = "https://github.com/user/my-project.git";

/** The repository at HOST/PATH, or null when the server does not have it. */
export const hosted = (session: ShellSession, host: string, path: string): Repo | null => {
  const name = `${host}/${path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "")}`;
  const server = asServer(session);
  const files = new Files(server);
  const dir = [`${SERVER}/${name}.git`, `${SERVER}/${name}`].find((d) => files.exists(`${d}/HEAD`));
  if (dir) return new Repo(server, { gitDir: dir, workTree: null });
  if (!Object.hasOwn(READY, name)) return null;
  const made = `${SERVER}/${name}.git`;
  createRepository(server, made, { bare: true, branch: "main" });
  const repo = new Repo(server, { gitDir: made, workTree: null });
  build(repo, READY[name]);
  return repo;
};

/** Hosts whose names mean something here. */
export const isKnownHost = (session: ShellSession, host: string): boolean => /^(www\.)?(github\.com|gitlab\.com|bitbucket\.org)$/.test(host) || new Files(asServer(session)).isDir(`${SERVER}/${host}`);
