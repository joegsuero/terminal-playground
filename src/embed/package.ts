/**
 * The npm package: the same terminal as the page for iframes, as the tag
 * `<terminal-playground>`. Its public side is written in package/index.d.ts, and
 * package/README.md explains it.
 *
 * This file is all that loads with the page that has the tag. The rest comes when a
 * terminal is about to be seen. It can also be imported where there is no page, as
 * when a site is rendered on a server.
 */
import type * as Package from "../../package";
import { COMPUTERS } from "./environments";
import type { StartFile } from "./files";
import { defineCommand as define, definitions } from "./registry";
import type { MountedTerminal } from "./terminal";
import { checkEnvironment, checkTheme } from "./url";

export const defineCommand: typeof Package.defineCommand = define;

const Base = typeof HTMLElement === "undefined" ? (class {} as typeof HTMLElement) : HTMLElement;

/** The files of the attribute, or what is wrong with it. */
const readFiles = (json: string): Record<string, string> => {
  const files = JSON.parse(json);
  if (typeof files !== "object" || files === null || Array.isArray(files) || Object.values(files).some((v) => typeof v !== "string")) throw new Error("not names and contents");
  return files;
};

export class TerminalPlaygroundElement extends Base implements Package.TerminalPlaygroundElement {
  static readonly observedAttributes = ["env", "run", "theme", "files"];

  private terminal?: MountedTerminal;
  private near?: IntersectionObserver;
  /** It is on the page and has been near the screen. */
  private seen = false;
  private waiting = false;
  private given?: Record<string, string>;

  get env() {
    return (this.getAttribute("env") ?? "linux") as Package.Environment;
  }
  set env(value) {
    this.setAttribute("env", value);
  }
  get run() {
    return this.getAttribute("run") ?? "";
  }
  set run(value) {
    this.setAttribute("run", value);
  }
  get theme() {
    return (this.getAttribute("theme") ?? "dark") as Package.Theme;
  }
  set theme(value) {
    this.setAttribute("theme", value);
  }
  get files() {
    return this.given ?? readFiles(this.getAttribute("files") ?? "{}");
  }
  set files(value) {
    this.given = value;
    this.changed();
  }

  restart() {
    this.terminal?.restart();
  }

  connectedCallback() {
    // Set by a framework before this code arrived, they hide the ones above.
    for (const name of ["env", "run", "theme", "files"] as const) {
      if (!Object.hasOwn(this, name)) continue;
      const value = this[name];
      delete this[name];
      Object.assign(this, { [name]: value });
    }
    if (!this.shadowRoot) {
      const style = document.createElement("style");
      style.textContent = ":host { display: block; height: 420px } :host([hidden]) { display: none }";
      this.attachShadow({ mode: "open" }).append(style);
    }
    if (typeof IntersectionObserver === "undefined") return this.show();
    this.near = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && this.show(), { rootMargin: "300px" });
    this.near.observe(this);
  }

  disconnectedCallback() {
    this.near?.disconnect();
    this.terminal?.close();
    this.terminal = undefined;
    this.seen = false;
  }

  attributeChangedCallback(name: string, before: string | null, now: string | null) {
    if (before === now) return;
    if (name === "theme" && !checkTheme(this.theme)) this.terminal?.setTheme(this.theme);
    else this.changed();
  }

  private show() {
    this.near?.disconnect();
    this.seen = true;
    this.changed();
  }

  /** Open it again as it is asked for now. Several changes at once count as one. */
  private changed() {
    if (!this.seen || this.waiting) return;
    this.waiting = true;
    queueMicrotask(async () => {
      const { mountTerminal } = await import("./terminal").catch(() => ({ mountTerminal: undefined }));
      this.waiting = false;
      if (!this.seen) return;
      this.terminal?.close();
      this.terminal = undefined;
      this.shadowRoot!.querySelector("p")?.remove();
      if (!mountTerminal) return this.say("The terminal could not load. Check your connection and reload the page.");

      const { env, run, theme } = this;
      const problem = env as string === "sql" ? "The sql terminal is not in the package, for its size. It works in an iframe: see docs/EMBED.md of Terminal Playground." : (checkEnvironment(env, Object.keys(COMPUTERS)) ?? checkTheme(theme));
      if (problem) return this.say(problem);
      let files: StartFile[];
      try {
        files = Object.entries(this.files);
      } catch {
        return this.say('The attribute "files" should be JSON, with names and contents: files=\'{"notes.txt": "hello"}\'');
      }
      this.terminal = mountTerminal(this.shadowRoot!, { env, run, theme, files, open: COMPUTERS[env], commands: definitions });
    });
  }

  /** For whoever is writing the page. */
  private say(problem: string) {
    const text = document.createElement("p");
    text.textContent = problem;
    text.style.cssText = "margin: 0; padding: 16px; background: #0a0c10; color: #ff8787; font: 14px/1.5 ui-monospace, Menlo, Consolas, monospace";
    this.shadowRoot!.append(text);
  }
}

if (typeof customElements !== "undefined" && !customElements.get("terminal-playground")) customElements.define("terminal-playground", TerminalPlaygroundElement);
