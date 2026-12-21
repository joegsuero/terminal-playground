/**
 * Put the keyboard back on the terminal: the pane that was last active, or the
 * first one. Used after an overlay (welcome, dialogs) closes, when Radix would
 * otherwise return focus to whatever opened it, which for the welcome is nothing.
 */
export const focusTerminal = () => {
  const textarea =
    document.querySelector<HTMLTextAreaElement>(
      "[data-pane-focused] textarea.xterm-helper-textarea"
    ) ?? document.querySelector<HTMLTextAreaElement>("textarea.xterm-helper-textarea");
  textarea?.focus();
};
