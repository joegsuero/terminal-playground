/** The "standard" font of figlet: six rows a character, "$" where a space must stay. */
const GLYPHS: Record<string, string> = {
  " ": " $\n $\n $\n $\n $\n $",
  "!": "  _ \n | |\n | |\n |_|\n (_)\n    ",
  "\"": "  _ _ \n ( | )\n  V V \n   $  \n   $  \n      ",
  "#": "    _  _   \n  _| || |_ \n |_  ..  _|\n |_      _|\n   |_||_|  \n           ",
  "$": "   _  \n  | | \n / __)\n \\__ \\\n (   /\n  |_| ",
  "%": "  _  __\n (_)/ /\n   / / \n  / /_ \n /_/(_)\n       ",
  "&": "   ___   \n  ( _ )  \n  / _ \\/\\\n | (_>  <\n  \\___/\\/\n         ",
  "'": "  _ \n ( )\n |/ \n  $ \n  $ \n    ",
  "(": "   __\n  / /\n | | \n | | \n | | \n  \\_\\",
  ")": " __  \n \\ \\ \n  | |\n  | |\n  | |\n /_/ ",
  "*": "       \n __/\\__\n \\    /\n /_  _\\\n   \\/  \n       ",
  "+": "        \n    _   \n  _| |_ \n |_   _|\n   |_|  \n        ",
  ",": "    \n    \n    \n  _ \n ( )\n |/ ",
  "-": "        \n        \n  _____ \n |_____|\n    $   \n        ",
  ".": "    \n    \n    \n  _ \n (_)\n    ",
  "/": "     __\n    / /\n   / / \n  / /  \n /_/   \n       ",
  "0": "   ___  \n  / _ \\ \n | | | |\n | |_| |\n  \\___/ \n        ",
  "1": "  _ \n / |\n | |\n | |\n |_|\n    ",
  "2": "  ____  \n |___ \\ \n   __) |\n  / __/ \n |_____|\n        ",
  "3": "  _____ \n |___ / \n   |_ \\ \n  ___) |\n |____/ \n        ",
  "4": "  _  _   \n | || |  \n | || |_ \n |__   _|\n    |_|  \n         ",
  "5": "  ____  \n | ___| \n |___ \\ \n  ___) |\n |____/ \n        ",
  "6": "   __   \n  / /_  \n | '_ \\ \n | (_) |\n  \\___/ \n        ",
  "7": "  _____ \n |___  |\n    / / \n   / /  \n  /_/   \n        ",
  "8": "   ___  \n  ( _ ) \n  / _ \\ \n | (_) |\n  \\___/ \n        ",
  "9": "   ___  \n  / _ \\ \n | (_) |\n  \\__, |\n    /_/ \n        ",
  ":": "    \n  _ \n (_)\n  _ \n (_)\n    ",
  ";": "    \n  _ \n (_)\n  _ \n ( )\n |/ ",
  "<": "   __\n  / /\n / / \n \\ \\ \n  \\_\\\n     ",
  "=": "        \n  _____ \n |_____|\n |_____|\n        \n        ",
  ">": " __  \n \\ \\ \n  \\ \\\n  / /\n /_/ \n     ",
  "?": "  ___ \n |__ \\\n   / /\n  |_| \n  (_) \n      ",
  "@": "    ____  \n   / __ \\ \n  / / _` |\n | | (_| |\n  \\ \\__,_|\n   \\____/ ",
  "A": "     _    \n    / \\   \n   / _ \\  \n  / ___ \\ \n /_/   \\_\\\n          ",
  "B": "  ____  \n | __ ) \n |  _ \\ \n | |_) |\n |____/ \n        ",
  "C": "   ____ \n  / ___|\n | |    \n | |___ \n  \\____|\n        ",
  "D": "  ____  \n |  _ \\ \n | | | |\n | |_| |\n |____/ \n        ",
  "E": "  _____ \n | ____|\n |  _|  \n | |___ \n |_____|\n        ",
  "F": "  _____ \n |  ___|\n | |_   \n |  _|  \n |_|    \n        ",
  "G": "   ____ \n  / ___|\n | |  _ \n | |_| |\n  \\____|\n        ",
  "H": "  _   _ \n | | | |\n | |_| |\n |  _  |\n |_| |_|\n        ",
  "I": "  ___ \n |_ _|\n  | | \n  | | \n |___|\n      ",
  "J": "      _ \n     | |\n  _  | |\n | |_| |\n  \\___/ \n        ",
  "K": "  _  __\n | |/ /\n | ' / \n | . \\ \n |_|\\_\\\n       ",
  "L": "  _     \n | |    \n | |    \n | |___ \n |_____|\n        ",
  "M": "  __  __ \n |  \\/  |\n | |\\/| |\n | |  | |\n |_|  |_|\n         ",
  "N": "  _   _ \n | \\ | |\n |  \\| |\n | |\\  |\n |_| \\_|\n        ",
  "O": "   ___  \n  / _ \\ \n | | | |\n | |_| |\n  \\___/ \n        ",
  "P": "  ____  \n |  _ \\ \n | |_) |\n |  __/ \n |_|    \n        ",
  "Q": "   ___  \n  / _ \\ \n | | | |\n | |_| |\n  \\__\\_\\\n        ",
  "R": "  ____  \n |  _ \\ \n | |_) |\n |  _ < \n |_| \\_\\\n        ",
  "S": "  ____  \n / ___| \n \\___ \\ \n  ___) |\n |____/ \n        ",
  "T": "  _____ \n |_   _|\n   | |  \n   | |  \n   |_|  \n        ",
  "U": "  _   _ \n | | | |\n | | | |\n | |_| |\n  \\___/ \n        ",
  "V": " __     __\n \\ \\   / /\n  \\ \\ / / \n   \\ V /  \n    \\_/   \n          ",
  "W": " __        __\n \\ \\      / /\n  \\ \\ /\\ / / \n   \\ V  V /  \n    \\_/\\_/   \n             ",
  "X": " __  __\n \\ \\/ /\n  \\  / \n  /  \\ \n /_/\\_\\\n       ",
  "Y": " __   __\n \\ \\ / /\n  \\ V / \n   | |  \n   |_|  \n        ",
  "Z": "  _____\n |__  /\n   / / \n  / /_ \n /____|\n       ",
  "[": "  __ \n | _|\n | | \n | | \n | | \n |__|",
  "\\": " __    \n \\ \\   \n  \\ \\  \n   \\ \\ \n    \\_\\\n       ",
  "]": "  __ \n |_ |\n  | |\n  | |\n  | |\n |__|",
  "^": "  /\\ \n |/\\|\n   $ \n   $ \n   $ \n     ",
  "_": "        \n        \n        \n        \n  _____ \n |_____|",
  "`": "  _ \n ( )\n  \\|\n  $ \n  $ \n    ",
  "a": "        \n   __ _ \n  / _` |\n | (_| |\n  \\__,_|\n        ",
  "b": "  _     \n | |__  \n | '_ \\ \n | |_) |\n |_.__/ \n        ",
  "c": "       \n   ___ \n  / __|\n | (__ \n  \\___|\n       ",
  "d": "      _ \n   __| |\n  / _` |\n | (_| |\n  \\__,_|\n        ",
  "e": "       \n   ___ \n  / _ \\\n |  __/\n  \\___|\n       ",
  "f": "   __ \n  / _|\n | |_ \n |  _|\n |_|  \n      ",
  "g": "        \n   __ _ \n  / _` |\n | (_| |\n  \\__, |\n  |___/ ",
  "h": "  _     \n | |__  \n | '_ \\ \n | | | |\n |_| |_|\n        ",
  "i": "  _ \n (_)\n | |\n | |\n |_|\n    ",
  "j": "    _ \n   (_)\n   | |\n   | |\n  _/ |\n |__/ ",
  "k": "  _    \n | | __\n | |/ /\n |   < \n |_|\\_\\\n       ",
  "l": "  _ \n | |\n | |\n | |\n |_|\n    ",
  "m": "            \n  _ __ ___  \n | '_ ` _ \\ \n | | | | | |\n |_| |_| |_|\n            ",
  "n": "        \n  _ __  \n | '_ \\ \n | | | |\n |_| |_|\n        ",
  "o": "        \n   ___  \n  / _ \\ \n | (_) |\n  \\___/ \n        ",
  "p": "        \n  _ __  \n | '_ \\ \n | |_) |\n | .__/ \n |_|    ",
  "q": "        \n   __ _ \n  / _` |\n | (_| |\n  \\__, |\n     |_|",
  "r": "       \n  _ __ \n | '__|\n | |   \n |_|   \n       ",
  "s": "      \n  ___ \n / __|\n \\__ \\\n |___/\n      ",
  "t": "  _   \n | |_ \n | __|\n | |_ \n  \\__|\n      ",
  "u": "        \n  _   _ \n | | | |\n | |_| |\n  \\__,_|\n        ",
  "v": "        \n __   __\n \\ \\ / /\n  \\ V / \n   \\_/  \n        ",
  "w": "           \n __      __\n \\ \\ /\\ / /\n  \\ V  V / \n   \\_/\\_/  \n           ",
  "x": "       \n __  __\n \\ \\/ /\n  >  < \n /_/\\_\\\n       ",
  "y": "        \n  _   _ \n | | | |\n | |_| |\n  \\__, |\n  |___/ ",
  "z": "      \n  ____\n |_  /\n  / / \n /___|\n      ",
  "{": "    __\n   / /\n  | | \n < <  \n  | | \n   \\_\\",
  "|": "  _ \n | |\n | |\n | |\n | |\n |_|",
  "}": " __   \n \\ \\  \n  | | \n   > >\n  | | \n /_/  ",
  "~": "  /\\/|\n |/\\/ \n   $  \n   $  \n   $  \n      ",
};

/** The characters that may take the place of an underscore, and which kind wins over which. */
const CLASSES = ["|", "/\\", "[]", "{}", "()", "<>"];
const classOf = (c: string) => CLASSES.findIndex((k) => k.includes(c));

/** What two characters become when they share a place, or undefined when they cannot. */
const smush = (a: string, b: string): string | undefined => {
  if (a === " ") return b;
  if (b === " ") return a;
  if (a === "$" || b === "$") return undefined;
  if (a === b) return a;
  const [x, y] = [classOf(a), classOf(b)];
  if (a === "_" && y >= 0) return b;
  if (b === "_" && x >= 0) return a;
  if (x >= 0 && y >= 0 && x !== y) return x > y ? a : b;
  return x === y && x >= 2 && x <= 4 ? "|" : undefined;
};

/** Put a character after what there is, as close as the font allows. */
const join = (rows: string[], glyph: string[]): string[] => {
  const width = rows[0].length;
  const near = Math.min(
    glyph[0].length,
    ...rows.map((row, i) => {
      const left = row.trimEnd().length;
      const right = glyph[i].length - glyph[i].trimStart().length;
      const gap = Math.max(0, width - left) + right;
      if (left === 0) return gap;
      // They may share one more place if the two that would meet can be one.
      return right < glyph[i].length && smush(row[left - 1], glyph[i][right]) !== undefined ? gap + 1 : gap;
    })
  );
  // At the start there is nothing on the left to share: the blank column goes away.
  const cut = Math.max(0, near - width);
  const shared = near - cut;
  return rows.map((row, i) => row.slice(0, width - shared) + [...row.slice(width - shared)].map((c, k) => smush(c, glyph[i][cut + k])!).join("") + glyph[i].slice(near));
};

const draw = (text: string): string[] => [...text].reduce((rows, c) => join(rows, (GLYPHS[c] ?? GLYPHS[" "]).split("\n")), Array<string>(6).fill(""));

/** A text in large letters, in lines that fit in `width`. */
export const banner = (text: string, width: number): string => {
  const blocks: string[][] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const longer = line ? `${line} ${word}` : word;
    if (line && draw(longer)[0].length >= width) {
      blocks.push(draw(line));
      line = word;
    } else line = longer;
  }
  if (line) blocks.push(draw(line));
  return blocks.map((rows) => rows.map((r) => r.replace(/\$/g, " ")).join("\n")).join("\n");
};
