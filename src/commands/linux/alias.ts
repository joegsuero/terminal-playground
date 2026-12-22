import { Command } from "@/types/types";
import { err, lines } from "./util";

const quoted = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

export const alias: Command = {
  name: "alias",
  description: "Give a command a short name",
  execute: (args, session) => {
    const aliases: Record<string, string> = session.aliases;
    const names = args.filter((a) => a !== "-p");
    if (names.length === 0) return lines(Object.keys(aliases).sort().map((n) => `alias ${n}=${quoted(aliases[n])}`));
    return names.flatMap((a) => {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(0, eq) : a;
      if (eq > 0) {
        if (/[\s$`"'\\/&|;<>()]/.test(name)) return [err(`bash: alias: \`${name}': invalid alias name`)];
        aliases[name] = a.slice(eq + 1);
        return [];
      }
      return Object.hasOwn(aliases, name) ? lines([`alias ${name}=${quoted(aliases[name])}`]) : [err(`bash: alias: ${name}: not found`)];
    });
  },
};

export const unalias: Command = {
  name: "unalias",
  description: "Remove an alias",
  execute: (args, session) => {
    if (args.length === 0) return [err("unalias: usage: unalias [-a] name [name ...]")];
    if (args[0] === "-a") {
      session.aliases = {};
      return [];
    }
    return args.flatMap((name) => {
      if (!Object.hasOwn(session.aliases, name)) return [err(`bash: unalias: ${name}: not found`)];
      delete session.aliases[name];
      return [];
    });
  },
};
