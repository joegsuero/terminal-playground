import type { ITheme } from "@xterm/xterm";

/**
 * xterm.js cannot read CSS variables, so the terminal palette is spelled out
 * here in hex. It mirrors the tokens in src/index.css: same background, text
 * and semantic colours, with the environment accent on the cursor.
 */
const DARK: ITheme = {
  background: "#0a0c10",
  foreground: "#d7dbe2",
  black: "#1a1e25",
  red: "#ff6b6b",
  green: "#3ddc84",
  yellow: "#f2c14e",
  blue: "#4ea1ff",
  magenta: "#c58cff",
  cyan: "#59c2ff",
  white: "#d7dbe2",
  brightBlack: "#5f6775",
  brightRed: "#ff8787",
  brightGreen: "#5ee59a",
  brightYellow: "#f7d06b",
  brightBlue: "#74b5ff",
  brightMagenta: "#d4a5ff",
  brightCyan: "#7fd3ff",
  brightWhite: "#ffffff",
};

const LIGHT: ITheme = {
  background: "#fbfcfd",
  foreground: "#1d222b",
  black: "#1d222b",
  red: "#d33a3a",
  green: "#12884b",
  yellow: "#9a6400",
  blue: "#1f6fd1",
  magenta: "#8a46c9",
  cyan: "#0a7fa8",
  white: "#5a6372",
  brightBlack: "#8a93a2",
  brightRed: "#e04848",
  brightGreen: "#14a35a",
  brightYellow: "#ad7300",
  brightBlue: "#2a7fe6",
  brightMagenta: "#9b55dd",
  brightCyan: "#0e93c2",
  brightWhite: "#14171c",
};

export const xtermTheme = (mode: "light" | "dark", accentHex: string): ITheme => {
  const base = mode === "light" ? LIGHT : DARK;
  return {
    ...base,
    cursor: accentHex,
    cursorAccent: base.background,
    // #RRGGBBAA: the accent at ~30% so selected text stays readable.
    selectionBackground: `${accentHex}4d`,
  };
};
