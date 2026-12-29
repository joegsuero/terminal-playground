import React from "react";

/** Asks the server for the page, not the browser's copy, and opens that one. */
const reload = async () => {
  await fetch(window.location.href, { cache: "reload" }).catch(() => {});
  window.location.reload();
};

/**
 * Keeps the page when a terminal cannot open. Each one is a file that loads
 * with its tab, and it may not arrive: a lost connection, or a page from before
 * a deploy that asks for a file the site no longer has. Without this, React
 * would take the whole page off the screen.
 */
export class TerminalBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        className="h-full rounded-lg border bg-terminal flex flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <h2 className="text-lg font-semibold">This terminal did not open</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          The site may have been updated while you were here, or the connection failed. Load the page again to get it.
          What you saved stays in this browser.
        </p>
        <button
          type="button"
          onClick={reload}
          className="inline-flex items-center justify-center h-9 touch:h-11 px-4 rounded-md border text-sm font-medium transition-colors hover:bg-accent"
        >
          Load the page again
        </button>
      </div>
    );
  }
}
