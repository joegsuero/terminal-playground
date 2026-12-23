/** The small programs people install to try `apt install`. */
import { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import { hasScreen, show, sizeOf } from "@/lib/screen/frame";
import type { ShellSession } from "@/lib/ShellSession";
import { banner } from "./figletFont";
import { err, lines, linesOf, parseFlags, text } from "./util";

const COWS: Record<string, string> = {
  default: "        \\   ^__^\n         \\  (eyes)\\_______\n            (__)\\       )\\/\\\n             tongue ||----w |\n                ||     ||",
  tux: "   \\\n    \\\n        .--.\n       |o_o |\n       |:_/ |\n      //   \\ \\\n     (|     | )\n    /'\\_   _/`\\\n    \\___)=(___/\n",
  small: "       \\   ,__,\n        \\  (eyes)____\n           (__)    )\\\n            tongue||--|| *",
};
const MODES: Record<string, string> = { b: "==", d: "xx", g: "$$", p: "@@", s: "**", t: "--", w: "OO", y: ".." };

/** Break a text at its spaces, in lines shorter than `width`. */
const wrap = (words: string, width: number): string[] => {
  const list: string[] = [];
  for (const paragraph of words.split(/\n\s*\n/)) {
    let line = "";
    for (let word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length >= width) {
        list.push(line);
        line = "";
      }
      while (word.length >= width) {
        list.push(word.slice(0, width - 1));
        word = word.slice(width - 1);
      }
      line = line ? `${line} ${word}` : word;
    }
    if (line) list.push(line);
  }
  return list.length > 0 ? list : [""];
};

const cow = (name: "cowsay" | "cowthink"): Command => ({
  name,
  description: name === "cowsay" ? "A cow says something" : "A cow thinks something",
  readsKeyboard: (args) => parseFlags(args, { value: "feTW" }).operands.length === 0 && !args.includes("-l"),
  execute: (args, _session, _history, stdin) => {
    const f = parseFlags(args, { bool: "bdgpstwynl", value: "feTW" });
    if (f.has("l")) return lines(["Cow files in /usr/share/cowsay/cows:", Object.keys(COWS).sort().join(" ")]);
    const body = COWS[(f.get("f") ?? "default").replace(/\.cow$/, "")];
    if (!body) return [err(`${name}: Could not find ${f.get("f")} cowfile!`)];
    const said = f.operands.length > 0 ? f.operands.join(" ") : stdin ?? "";
    const rows = f.has("n") ? linesOf(said) : wrap(said, Number(f.get("W") ?? 40));
    const width = Math.max(...rows.map((r) => r.length));
    const think = name === "cowthink";
    const edge = (i: number) => (think ? "()" : rows.length === 1 ? "<>" : i === 0 ? "/\\" : i === rows.length - 1 ? "\\/" : "||");
    const mode = Object.keys(MODES).find((m) => f.has(m));
    const eyes = (f.get("e") ?? (mode ? MODES[mode] : "oo")).slice(0, 2).padEnd(2);
    const tongue = (f.get("T") ?? (mode === "d" || mode === "s" ? "U " : "  ")).slice(0, 2).padEnd(2);
    const art = body.replace("eyes", eyes).replace("tongue", tongue);
    // Its thoughts are bubbles.
    const drawn = think ? art.replace(/^( +)\\(?=(?:\n| {2,}| {1,3}[\\^.,(]))/gm, "$1o") : art;
    return lines([` ${"_".repeat(width + 2)} `, ...rows.map((r, i) => `${edge(i)[0]} ${r.padEnd(width)} ${edge(i)[1]}`), ` ${"-".repeat(width + 2)} `, drawn]);
  },
});
export const cowsay = cow("cowsay");
export const cowthink = cow("cowthink");

export const figlet: Command = {
  name: "figlet",
  description: "Write a text in large letters",
  readsKeyboard: (args) => parseFlags(args, { value: "wfmI" }).operands.length === 0,
  execute: (args, session: ShellSession, _history, stdin) => {
    const f = parseFlags(args, { bool: "ctlrkpWSs", value: "wf" });
    const font = f.get("f");
    if (font && font.replace(/\.flf$/, "") !== "standard") return [err(`figlet: ${font}: Unable to open font file`)];
    const width = f.has("t") ? session.columns ?? 80 : Number(f.get("w") ?? 80);
    const rows = (f.operands.length > 0 ? [f.operands.join(" ")] : linesOf(stdin ?? "")).map((l) => banner(l, width)).join("\n").split("\n");
    const wide = Math.max(...rows.map((r) => r.length));
    return lines(rows.map((r) => (f.has("c") ? " ".repeat(Math.max(0, Math.floor((width - wide) / 2))) + r : f.has("r") ? " ".repeat(Math.max(0, width - wide - 1)) + r : r)));
  },
};

const FORTUNES = `Simplicity is prerequisite for reliability.
		-- Edsger W. Dijkstra
%
The best way to get accurate information on Usenet is to post something
wrong and wait for corrections.
%
There are only two hard things in Computer Science: cache invalidation
and naming things.
		-- Phil Karlton
%
Any sufficiently advanced bug is indistinguishable from a feature.
%
There are 10 types of people in the world: those who understand binary,
and those who don't.
%
If at first you don't succeed, call it version 1.0.
%
Q:	How many system administrators does it take to change a light bulb?
A:	None. It works on my machine.
%
Weeks of coding can save you hours of planning.
%
A journey of a thousand miles begins with a single step.
		-- Lao Tzu
%
You will be awarded a medal for disregarding safety in saving someone.
%
Never test for an error condition you don't know how to handle.
%
It is a very hard undertaking to seek to please everybody.
		-- Publilius Syrus`.split("\n%\n");

export const fortune: Command = {
  name: "fortune",
  description: "Print something short to think about",
  execute: () => lines([FORTUNES[Math.floor(Math.random() * FORTUNES.length)]]),
};

export const lolcat: Command = {
  name: "lolcat",
  description: "Print a text in the colours of the rainbow",
  readsKeyboard: (args) => args.every((a) => a.startsWith("-")),
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const names = args.filter((a) => !a.startsWith("-"));
    let content = "";
    for (const n of names) {
      const file = session.readForRedirect(n);
      if ("error" in file) {
        io.write([err(`lolcat: ${n}: ${file.error}`)]);
        return 1;
      }
      content += file.content;
    }
    if (names.length === 0) content = io.in?.rest() ?? (yield* io.interpreter.typed());
    // In a pipe it is only a cat.
    if (!io.interpreter.isLive(io)) return io.write(text(content));
    const start = Math.random() * 256;
    const colour = (x: number) => [0, 2, 4].map((k) => Math.round(Math.sin(0.1 * x + (k * Math.PI) / 3) * 127 + 128)).join(";");
    io.write(text(content.split("\n").map((l, row) => (l === "" ? l : [...l].map((c, i) => `\x1b[38;2;${colour(start + row + i / 3)}m${c}`).join("") + "\x1b[0m")).join("\n")));
  },
};

const ENGINE = `      ====        ________                ___________ 
  _D _|  |_______/        \\__I_I_____===__|_________| 
   |(_)---  |   H\\________/ |   |        =|___ ___|   
   /     |  |   H  |  |     |   |         ||_| |_||   
  |      |  |   H  |__--------------------| [___] |   
  | ________|___H__/__|_____/[][]~\\_______|       |   
  |/ |   |-----------I_____I [][] []  D   |=======|__ `.split("\n");
const WHEELS = [
  ["__/ =| o |=-~~\\  /~~\\  /~~\\  /~~\\ ____Y___________|__ ", " |/-=|___|=    ||    ||    ||    |_____/~\\___/        ", "  \\_/      \\O=====O=====O=====O/      \\_/             "],
  ["__/ =| o |=-~~\\  /~~\\  /~~\\  /~~\\ ____Y___________|__ ", " |/-=|___|=   O=====O=====O=====O|_____/~\\___/        ", "  \\_/      \\__/  \\__/  \\__/  \\__/      \\_/             "],
  ["__/ =| o |=-~O=====O=====O=====O\\ ____Y___________|__ ", " |/-=|___|=    ||    ||    ||    |_____/~\\___/        ", "  \\_/      \\__/  \\__/  \\__/  \\__/      \\_/             "],
  ["__/ =| o |=-O=====O=====O=====O \\ ____Y___________|__ ", " |/-=|___|=    ||    ||    ||    |_____/~\\___/        ", "  \\_/      \\__/  \\__/  \\__/  \\__/      \\_/             "],
  ["__/ =| o |=-~~\\  /~~\\  /~~\\  /~~\\ ____Y___________|__ ", " |/-=|___|=O=====O=====O=====O   |_____/~\\___/        ", "  \\_/      \\__/  \\__/  \\__/  \\__/      \\_/             "],
];
const COAL = ["", "", "    _________________         ", "   _|                \\_____A  ", " =|                        |  ", " -|                        |  ", "__|________________________|_ ", "|__________________________|_ ", "   |_D__D__D_|  |_D__D__D_|   ", "    \\_/   \\_/    \\_/   \\_/    "];
const SMOKE = ["(   )", "(    )", "(  )", "(@@)", " (@)", "@@", "@", "O", "o", "."];

export const sl: Command = {
  name: "sl",
  description: "What you get for typing sl instead of ls",
  execute: () => [],
  *run(_args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    if (!hasScreen(io)) return;
    const { columns } = sizeOf(session);
    for (let x = columns - 1; x > -84; x--) {
      const { rows, columns: width } = sizeOf(session);
      const train = [...ENGINE, ...WHEELS[Math.abs(x) % WHEELS.length]].map((l, i) => l.padEnd(54) + (COAL[i] ?? ""));
      const puffs = Array.from({ length: 5 }, (_, i) => {
        const age = i * 2 + (Math.abs(x) % 2);
        return " ".repeat(8 + i * 5) + SMOKE[Math.min(SMOKE.length - 1, 9 - Math.min(9, age))];
      }).reverse();
      const top = Math.max(0, Math.floor((rows - 16) / 2));
      const picture = [...Array<string>(top).fill(""), ...puffs, ...train].slice(0, rows);
      // It does not stop for anyone: Ctrl+C included.
      const due = Date.now() + 40;
      while (Date.now() < due) yield* show({ lines: picture.map((l) => (x >= 0 ? " ".repeat(x) + l : l.slice(-x)).slice(0, width)), raw: true }, Math.max(1, due - Date.now()));
    }
  },
};
