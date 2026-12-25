/** The keyboard shortcuts of the terminal, as the help panels list them. */
export const EDITING_KEYS: [keys: string, what: string][] = [
  ["Tab", "Complete a command, an option or a file"],
  ["→", "Take the suggestion in grey"],
  ["↑ ↓", "Earlier and later commands"],
  ["Ctrl R", "Search the history"],
  ["Alt .", "Last word of the command before"],
  ["Ctrl A / Ctrl E", "Start and end of the line"],
  ["Ctrl ← / Ctrl →", "One word back and forward"],
  ["Ctrl U / Ctrl K", "Cut to the start, to the end"],
  ["Ctrl W / Ctrl Y", "Cut a word, paste what was cut"],
  ["Ctrl _", "Undo"],
  ["Ctrl L", "Clear the screen"],
  ["Ctrl C", "Stop the command, or copy when text is selected"],
  ["Ctrl Z", "Suspend the command; fg brings it back"],
  ["Ctrl V", "Paste"],
];

/** After Ctrl+B. */
export const PANE_KEYS: [keys: string, what: string][] = [
  ['%  "', "Split side by side, top and bottom"],
  ["← ↑ ↓ →", "Go to another pane"],
  ["Ctrl ← ↑ ↓ →", "Resize the pane"],
  ["z", "Zoom the pane, and back"],
  ["x", "Close the pane"],
  ["c  &", "New window, close it"],
  ["n  p  0-9", "Next, previous, or that window"],
  ["?", "This help"],
];

/** The same on a phone, with the row of keys under the terminal. */
export const TOUCH_KEYS: [keys: string, what: string][] = [
  ["Tab", "Complete a command, an option or a file"],
  ["↑ ↓", "Earlier and later commands"],
  ["→", "Take the suggestion in grey"],
  ["^C", "Stop the command"],
  ["Ctrl", "Goes with the next letter: Ctrl, then R, searches the history"],
  ["Esc", "Leave insert mode in vim"],
];

/**
 * Keys a phone keyboard does not have, or hides behind long presses, but a
 * shell needs all the time. Shown only on touch screens, under the terminal.
 */
export const PHONE_KEYS: { label: string; data: string; aria: string; mod?: boolean }[] = [
  { label: "Tab", data: "\t", aria: "Tab (complete)", mod: true },
  { label: "Ctrl", data: "", aria: "Control, for the next key", mod: true },
  { label: "Esc", data: "\x1b", aria: "Escape", mod: true },
  { label: "^C", data: "\x03", aria: "Control C (cancel)", mod: true },
  { label: "↑", data: "\x1b[A", aria: "Previous command" },
  { label: "↓", data: "\x1b[B", aria: "Next command" },
  { label: "←", data: "\x1b[D", aria: "Cursor left" },
  { label: "→", data: "\x1b[C", aria: "Cursor right" },
  { label: "|", data: "|", aria: "Pipe" },
  { label: "-", data: "-", aria: "Dash" },
  { label: "/", data: "/", aria: "Slash" },
  { label: "~", data: "~", aria: "Tilde" },
  { label: "$", data: "$", aria: "Dollar" },
  { label: ">", data: ">", aria: "Redirect" },
  { label: "&", data: "&", aria: "Ampersand" },
  { label: "*", data: "*", aria: "Asterisk" },
  { label: "'", data: "'", aria: "Quote" },
  { label: '"', data: '"', aria: "Double quote" },
];
