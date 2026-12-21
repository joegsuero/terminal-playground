/** What every environment's terminal component receives from the workbench. */
export interface EnvironmentTerminalProps {
  themeMode: "light" | "dark";
  /** The environment accent as hex, for xterm's cursor and selection. */
  accentHex: string;
  /** Any keystroke in any pane. */
  onInput?: () => void;
}
