/**
 * One terminal inside somebody else's page. No React and nothing of the
 * playground around it (lessons, achievements, saved work, analytics): only
 * xterm, the line editor and the computer behind it.
 *
 * What a good guest does:
 * - It starts clean and keeps nothing.
 * - It does not take the keyboard when the page loads, which would also scroll
 *   the page to it. Someone who moves with Tab goes over it: Enter goes in and
 *   Shift+Tab comes out, since inside Tab completes.
 * - Links in the output do nothing: whoever wrote the text may not be whoever
 *   owns the page.
 */
import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";
import xtermCss from "@xterm/xterm/css/xterm.css?inline";
import { PHONE_KEYS } from "@/components/Terminal/keys";
import { xtermTheme } from "@/components/Terminal/xtermTheme";
import { wrapWords } from "@/lib/ansi";
import { ENVIRONMENTS_BY_ID } from "@/lib/environments";
import type { ReadlineShell } from "@/lib/ReadlineShell";
import type { Computer } from "./environments";
import { placeFiles } from "./files";
import type { Definition } from "./registry";
import css from "./terminal.css?inline";
import { EmbedOptions, Theme, typedLines } from "./url";

export interface MountOptions extends EmbedOptions {
  /** Makes the computer behind it. */
  open: () => Promise<Computer>;
  /** Commands the page adds to it. */
  commands?: Map<string, Definition>;
  /** A link at the foot, to where the terminal comes from. */
  link?: { text: string; href: string };
}

export interface MountedTerminal {
  /** Forget everything and begin again. */
  restart(): void;
  setTheme(theme: Theme): void;
  close(): void;
}

const COLOURS = {
  dark: { text: "#d7dbe2", muted: "#949dad", raised: "#14181f", border: "#262b35", key: "#222731" },
  light: { text: "#1d222b", muted: "#5a6372", raised: "#eff1f5", border: "#dfe3ea", key: "#dfe3ea" },
};

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent?: Node): HTMLElementTagNameMap[K] => {
  const made = document.createElement(tag);
  made.className = className;
  parent?.appendChild(made);
  return made;
};

const media = (query: string) => window.matchMedia?.(query);

/** What is behind the screen for as long as nobody starts over. */
interface Running {
  computer: Computer;
  term: Terminal;
  fit: FitAddon;
  shell: ReadlineShell;
}

/** @param root where it goes: an element with a height of its own, or its shadow root. */
export const mountTerminal = (root: HTMLElement | ShadowRoot, options: MountOptions): MountedTerminal => {
  const { env, files, run, link, open, commands } = options;
  const { name, accent } = ENVIRONMENTS_BY_ID[env];
  let { theme } = options;

  const style = document.createElement("style");
  style.textContent = xtermCss + css;
  const box = element("section", "tp");
  box.tabIndex = 0;
  box.setAttribute("aria-label", `${name} terminal. Press Enter to type in it, and Shift+Tab to leave it.`);
  const screen = element("div", "tp-screen", box);
  const keys = element("div", "tp-keys", box);
  const bar = element("div", "tp-bar", box);
  root.append(style, box);

  // ---- Colours ---------------------------------------------------------------

  const prefersLight = media("(prefers-color-scheme: light)");
  const mode = () => (theme === "auto" ? (prefersLight?.matches ? "light" : "dark") : theme);
  const paint = () => {
    const colours = xtermTheme(mode(), accent[mode()].hex);
    const values = { ...COLOURS[mode()], background: colours.background!, accent: accent[mode()].hex, scheme: mode() };
    for (const [key, value] of Object.entries(values)) box.style.setProperty(`--tp-${key}`, value);
    if (running) running.term.options.theme = colours;
  };

  // ---- The terminal ------------------------------------------------------------

  let running: Running | undefined;
  /** Counts the starts: one that took long may find that another came after it. */
  let turn = 0;
  let closed = false;
  let ctrl = false;

  const stop = () => {
    running?.shell.dispose();
    running?.term.dispose();
    running?.computer.close();
    running = undefined;
    screen.replaceChildren();
  };

  const notice = (text: string) => {
    screen.replaceChildren();
    element("p", "tp-notice", screen).textContent = text;
  };

  /** Ctrl+C copies what is selected, and stops the command when nothing is. */
  const onKey = (term: Terminal, e: KeyboardEvent): boolean => {
    if (e.type !== "keydown") return true;
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      box.focus();
      return false;
    }
    if (!e.ctrlKey || e.altKey || e.metaKey) return true;
    const key = e.key.toLowerCase();
    if (key === "v") return !e.shiftKey && term.buffer.active.type !== "normal";
    if (key !== "c" || (!e.shiftKey && !term.hasSelection())) return true;
    // Ctrl+Shift+C would open the developer tools.
    e.preventDefault();
    // Not navigator.clipboard, which an iframe may only use if the page allows it.
    if (term.hasSelection()) document.execCommand("copy");
    term.clearSelection();
    return false;
  };

  const openShell = (computer: Computer, term: Terminal, Shell: typeof ReadlineShell): ReadlineShell => {
    const session = computer.createSession();
    session.panes = false;
    const shell: ReadlineShell = new Shell(term, session, {
      // After `exit` there is another shell, on the same files.
      onExit: () => {
        shell.dispose();
        if (running?.shell !== shell) return;
        term.reset();
        running.shell = openShell(computer, term, Shell);
      },
      onUpdate: () => {},
      translate: (data) => {
        if (!ctrl || !/^[a-z[\]\\_ ]$/i.test(data)) return data;
        holdCtrl(false);
        return String.fromCharCode(data.toUpperCase().charCodeAt(0) & 31);
      },
    });
    term.write(wrapWords(session.welcome(true), term.cols));
    shell.start(false);
    return shell;
  };

  const start = async () => {
    const mine = ++turn;
    stop();
    notice("Starting…");
    try {
      const [xterm, addon, { ReadlineShell }, computer] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@/lib/ReadlineShell"), open()]);
      placeFiles(computer.vfs, computer.folder, files);
      if (commands?.size) (await import("./commands")).installCommands(computer.vfs, commands.values());
      if (closed || mine !== turn) return computer.close();

      const calm = media("(prefers-reduced-motion: reduce)")?.matches ?? false;
      const term = new xterm.Terminal({
        convertEol: true,
        cursorBlink: !calm,
        fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", Menlo, Consolas, monospace',
        fontSize: screen.clientWidth < 640 ? 13 : 14,
        lineHeight: 1.2,
        scrollback: 5000,
        linkHandler: { activate: () => {} },
      });
      const fit = new addon.FitAddon();
      term.loadAddon(fit);
      term.attachCustomKeyEventHandler((e) => onKey(term, e));
      screen.replaceChildren();
      term.open(element("div", "", screen));
      // Tab goes over it: see above.
      if (term.textarea) term.textarea.tabIndex = -1;
      fit.fit();
      running = { computer, term, fit, shell: openShell(computer, term, ReadlineShell) };
      paint();
      const typed = typedLines(run);
      if (typed) term.input(typed, false);
    } catch (e) {
      if (closed || mine !== turn) return;
      stop();
      notice("The terminal could not start. Check your connection, and press Start over to try again.");
      console.error("terminal-playground:", e);
    }
  };

  // ---- The foot and the keys of a phone ------------------------------------------

  element("span", "tp-name", bar).textContent = name;
  const actions = element("span", "tp-actions", bar);
  const again = element("button", "", actions);
  again.type = "button";
  again.textContent = "Start over";
  again.onclick = () => void start().then(() => running?.term.focus());
  if (link) {
    const a = element("a", "", actions);
    a.textContent = `${link.text} ↗`;
    a.href = link.href;
    a.target = "_blank";
    a.rel = "noopener";
  }

  keys.setAttribute("role", "toolbar");
  keys.setAttribute("aria-label", "Terminal keys");
  let ctrlKey: HTMLButtonElement;
  const holdCtrl = (on: boolean) => {
    ctrl = on;
    ctrlKey.setAttribute("aria-pressed", String(on));
  };
  for (const { label, data, aria } of PHONE_KEYS) {
    const key = element("button", "", keys);
    key.type = "button";
    key.textContent = label;
    key.setAttribute("aria-label", aria);
    // The focus, and with it the keyboard of the phone, stays in the terminal.
    key.onpointerdown = (e) => e.preventDefault();
    key.onclick = data === "" ? () => holdCtrl(!ctrl) : () => running?.term.input(data, true);
    if (data === "") ctrlKey = key;
  }

  box.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.target !== box) return;
    e.preventDefault();
    running?.term.focus();
  });

  const resized = new ResizeObserver(() => {
    if (running && screen.clientWidth > 0 && screen.clientHeight > 0) running.fit.fit();
  });
  resized.observe(screen);
  prefersLight?.addEventListener("change", paint);

  paint();
  void start();

  return {
    restart: () => void start(),
    setTheme: (next) => {
      theme = next;
      paint();
    },
    close: () => {
      closed = true;
      stop();
      resized.disconnect();
      prefersLight?.removeEventListener("change", paint);
      style.remove();
      box.remove();
    },
  };
};
