/** The commands the page has defined (commands.ts makes them work). Apart, for the page asks for them before any terminal opens. */
import type { CommandHandler, CommandOptions } from "../../package";

export interface Definition extends CommandOptions {
  name: string;
  handler: CommandHandler;
}

const NAME = /^[A-Za-z_][\w.+-]*$/;
/** The shell does these itself, before it looks for a program. */
const TAKEN = /^(?:alias|bg|break|case|cd|command|continue|declare|do|done|echo|elif|else|esac|eval|exec|exit|export|false|fg|fi|for|function|help|history|if|in|jobs|kill|let|local|printf|pwd|read|return|select|set|shift|source|test|then|trap|true|type|ulimit|umask|unalias|unset|until|wait|while)$/;

export const definitions = new Map<string, Definition>();

export const defineCommand = (name: string, handler: CommandHandler, options: CommandOptions = {}): void => {
  if (!NAME.test(name)) throw new TypeError(`"${name}" is not a name for a command: use letters, digits, "-", "_" and "."`);
  if (TAKEN.test(name)) throw new TypeError(`"${name}" is a part of the shell, which would run its own`);
  definitions.set(name, { name, handler, description: options.description });
};
