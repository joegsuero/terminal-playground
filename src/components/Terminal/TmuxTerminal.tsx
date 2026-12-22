import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { ReplSession, EditorRequest } from "@/lib/repl";
import { ReadlineShell } from "@/lib/ReadlineShell";
import { saveSoon } from "./storage";
import { EditorOverlay } from "./EditorOverlay";
import { useTerminalStore } from "@/store/terminalStore";
import { xtermTheme as buildXtermTheme } from "./xtermTheme";
import { KeyBar } from "./KeyBar";
import { KeyHelp } from "./KeyHelp";
import { useTerminalSettings } from "@/store/terminalSettings";

// ---- Pane layout tree -----------------------------------------------------

type PaneNode =
  | { kind: "pane"; id: string }
  /** `share` is the part of the space the first half takes, from 0 to 1. */
  | { kind: "split"; id: string; dir: "h" | "v"; share: number; a: PaneNode; b: PaneNode };

interface WindowState {
  id: string;
  root: PaneNode;
  /** The pane that fills the window for now. */
  zoomed?: string;
}

interface PaneRuntime {
  term: Terminal;
  fit: FitAddon;
  shell: ReadlineShell;
  session: ReplSession;
  started?: boolean;
}

let idCounter = 1;
const nextId = (p: string) => `${p}${idCounter++}`;

const collectLeaves = (node: PaneNode): string[] =>
  node.kind === "pane" ? [node.id] : [...collectLeaves(node.a), ...collectLeaves(node.b)];

const replaceLeaf = (node: PaneNode, id: string, repl: PaneNode): PaneNode => {
  if (node.kind === "pane") return node.id === id ? repl : node;
  return { ...node, a: replaceLeaf(node.a, id, repl), b: replaceLeaf(node.b, id, repl) };
};

const removeLeaf = (node: PaneNode, id: string): PaneNode | null => {
  if (node.kind === "pane") return node.id === id ? null : node;
  const a = removeLeaf(node.a, id);
  const b = removeLeaf(node.b, id);
  if (a === null) return b;
  if (b === null) return a;
  return { ...node, a, b };
};

const clampShare = (share: number) => Math.min(0.9, Math.max(0.1, share));

/** Give the split with this id another share. */
const setShare = (node: PaneNode, id: string, share: number): PaneNode =>
  node.kind === "pane" ? node : node.id === id ? { ...node, share: clampShare(share) } : { ...node, a: setShare(node.a, id, share), b: setShare(node.b, id, share) };

/** Move the nearest border around a pane that runs in that direction. */
const nudge = (node: PaneNode, pane: string, dir: "h" | "v", by: number): PaneNode => {
  if (node.kind === "pane") return node;
  const side = collectLeaves(node.a).includes(pane) ? "a" : "b";
  const inner = nudge(node[side], pane, dir, by);
  if (inner !== node[side]) return { ...node, [side]: inner };
  return node.dir === dir ? { ...node, share: clampShare(node.share + by) } : node;
};

interface TmuxTerminalProps {
  themeMode?: "light" | "dark";
  /** Create a fresh session for a new pane (sharing the backing engine). */
  createSession: () => ReplSession;
  /** Serialize the shared backing engine for persistence. */
  serialize: () => string;
  /** localStorage key under which the engine state is persisted. */
  storageKey: string;
  /** Accent colour (hex) of the environment: cursor, session tag, active pane. */
  accentHex: string;
  /** Label shown in the status bar (e.g. "linux", "docker"). */
  label?: string;
  /** Called on every key the user sends to a pane (first-visit hint uses it). */
  onInput?: () => void;
}

export const TmuxTerminal: React.FC<TmuxTerminalProps> = ({
  themeMode = "dark",
  createSession,
  serialize,
  storageKey,
  accentHex,
  label = "playground",
  onInput,
}) => {
  const runtimes = useRef<Map<string, PaneRuntime>>(new Map());
  const prefixMode = useRef(false);
  const handlersRef = useRef<{
    onEditor: (paneId: string, req: EditorRequest) => void;
    onExit: (paneId: string) => void;
    onUpdate: () => void;
    onCommand: (line: string, success: boolean, cwd?: string) => void;
    onPrefixKey: (paneId: string, e: KeyboardEvent) => boolean;
    onInput: () => void;
  }>({
    onEditor: () => {},
    onExit: () => {},
    onUpdate: () => {},
    onCommand: () => {},
    onPrefixKey: () => true,
    onInput: () => {},
  });

  const themeRef = useRef(themeMode);
  themeRef.current = themeMode;

  const [windows, setWindows] = useState<WindowState[]>([]);
  const [activeWindowId, setActiveWindowId] = useState("");
  const [activePaneId, setActivePaneId] = useState("");
  const [editor, setEditor] = useState<{ paneId: string; req: EditorRequest } | null>(null);
  const [clock, setClock] = useState(() => new Date());
  const [statusTick, setStatusTick] = useState(0);
  const [keyHelp, setKeyHelp] = useState(false);
  /** Ctrl of the key bar: read by the panes, shown by the bar. */
  const ctrlHeld = useRef(false);
  const [ctrl, setCtrl] = useState(false);
  const settings = useTerminalSettings();

  const { commandToExecute, clearCommand } = useTerminalStore();
  const recordCommand = useTerminalStore((s) => s.recordCommand);
  const noteRun = useTerminalStore((s) => s.noteRun);

  // ---- Persistence --------------------------------------------------------
  const persist = useCallback(() => saveSoon(storageKey, serialize), [serialize, storageKey]);

  // ---- Pane runtime creation ---------------------------------------------
  const xtermTheme = useMemo(
    () => buildXtermTheme(themeMode, accentHex),
    [themeMode, accentHex]
  );

  // Panes outlive theme changes: repaint the ones that already exist.
  useEffect(() => {
    runtimes.current.forEach((r) => {
      r.term.options.theme = xtermTheme;
    });
  }, [xtermTheme]);

  // The same for the text size and the rest of the settings.
  useEffect(() => {
    runtimes.current.forEach(({ term, fit }) => {
      term.options.fontSize = settings.fontSize;
      term.options.cursorBlink = settings.blink;
      term.options.screenReaderMode = settings.screenReader;
      try {
        fit.fit();
      } catch {
        /* not on the screen yet */
      }
    });
  }, [settings.fontSize, settings.blink, settings.screenReader]);

  const createPane = useCallback((): string => {
    const id = nextId("p");
    const term = new Terminal({
      convertEol: true,
      cursorBlink: useTerminalSettings.getState().blink,
      screenReaderMode: useTerminalSettings.getState().screenReader,
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", Menlo, Consolas, monospace',
      fontSize: useTerminalSettings.getState().fontSize,
      lineHeight: 1.2,
      theme: xtermTheme,
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);

    const session = createSession();
    const shell = new ReadlineShell(term, session, {
      onEditor: (req) => handlersRef.current.onEditor(id, req),
      onExit: () => handlersRef.current.onExit(id),
      onUpdate: () => handlersRef.current.onUpdate(),
      onCommand: (line, success, cwd) =>
        handlersRef.current.onCommand(line, success, cwd),
      translate: (data) => {
        if (!ctrlHeld.current || !/^[a-z[\]\\_ ]$/i.test(data)) return data;
        ctrlHeld.current = false;
        setCtrl(false);
        return String.fromCharCode(data.toUpperCase().charCodeAt(0) & 31);
      },
      suggestions: () => useTerminalSettings.getState().suggestions,
    });

    term.onData(() => handlersRef.current.onInput());

    // A key the tmux prefix consumed (the "o" of Ctrl+B o) still produces a
    // keypress, which xterm would type into the prompt: drop that one too.
    let swallowKeypress = false;
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === "keypress") {
        const swallow = swallowKeypress;
        swallowKeypress = false;
        return !swallow;
      }
      if (e.type !== "keydown") return true;
      if (clipboardKey(term, e)) return false;
      const pass = handlersRef.current.onPrefixKey(id, e);
      swallowKeypress = !pass;
      return pass;
    });

    runtimes.current.set(id, { term, fit, shell, session });
    return id;
  }, [xtermTheme, createSession]);

  // ---- Initial window -----------------------------------------------------
  useEffect(() => {
    const paneId = createPane();
    const winId = nextId("w");
    setWindows([{ id: winId, root: { kind: "pane", id: paneId } }]);
    setActiveWindowId(winId);
    setActivePaneId(paneId);
    const map = runtimes.current;
    return () => {
      map.forEach((r) => {
        r.shell.dispose();
        r.term.dispose();
      });
      map.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Clock --------------------------------------------------------------
  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000 * 30);
    return () => clearInterval(t);
  }, []);

  const focusPane = useCallback((id: string) => {
    setActivePaneId(id);
    setTimeout(() => runtimes.current.get(id)?.term.focus(), 0);
  }, []);

  // ---- Layout operations --------------------------------------------------
  const splitActive = useCallback(
    (dir: "h" | "v") => {
      const newId = createPane();
      setWindows((wins) =>
        wins.map((w) => {
          if (w.id !== activeWindowId) return w;
          const repl: PaneNode = {
            kind: "split",
            id: nextId("s"),
            dir,
            share: 0.5,
            a: { kind: "pane", id: activePaneId },
            b: { kind: "pane", id: newId },
          };
          return { ...w, root: replaceLeaf(w.root, activePaneId, repl), zoomed: undefined };
        })
      );
      focusPane(newId);
    },
    [activeWindowId, activePaneId, createPane, focusPane]
  );

  const closePane = useCallback(
    (paneId: string) => {
      const rt = runtimes.current.get(paneId);
      if (rt) {
        rt.shell.dispose();
        rt.term.dispose();
        runtimes.current.delete(paneId);
      }

      setWindows((wins) => {
        const win = wins.find((w) => w.id === activeWindowId);
        if (!win) return wins;
        const newRoot = removeLeaf(win.root, paneId);

        if (newRoot === null) {
          // Window emptied: drop it (or recreate a fresh one if it was the last).
          const remaining = wins.filter((w) => w.id !== activeWindowId);
          if (remaining.length === 0) {
            const np = createPane();
            const nw = nextId("w");
            setActiveWindowId(nw);
            focusPane(np);
            return [{ id: nw, root: { kind: "pane", id: np } }];
          }
          const target = remaining[0];
          setActiveWindowId(target.id);
          focusPane(collectLeaves(target.root)[0]);
          return remaining;
        }

        focusPane(collectLeaves(newRoot)[0]);
        return wins.map((w) => (w.id === activeWindowId ? { ...w, root: newRoot, zoomed: undefined } : w));
      });
    },
    [activeWindowId, createPane, focusPane]
  );

  const newWindow = useCallback(() => {
    const paneId = createPane();
    const winId = nextId("w");
    setWindows((wins) => [...wins, { id: winId, root: { kind: "pane", id: paneId } }]);
    setActiveWindowId(winId);
    focusPane(paneId);
  }, [createPane, focusPane]);

  const selectWindow = useCallback(
    (idx: number) => {
      setWindows((wins) => {
        const w = wins[idx];
        if (w) {
          setActiveWindowId(w.id);
          focusPane(collectLeaves(w.root)[0]);
        }
        return wins;
      });
    },
    [focusPane]
  );

  const cycleWindow = useCallback(
    (delta: number) => {
      setWindows((wins) => {
        const i = wins.findIndex((w) => w.id === activeWindowId);
        const next = wins[(i + delta + wins.length) % wins.length];
        if (next) {
          setActiveWindowId(next.id);
          focusPane(collectLeaves(next.root)[0]);
        }
        return wins;
      });
    },
    [activeWindowId, focusPane]
  );

  /** Change the window on the screen. */
  const changeWindow = useCallback(
    (change: (w: WindowState) => WindowState) => setWindows((wins) => wins.map((w) => (w.id === activeWindowId ? change(w) : w))),
    [activeWindowId]
  );

  const moveFocus = useCallback(
    (delta: number) => {
      const win = windows.find((w) => w.id === activeWindowId);
      if (!win) return;
      const leaves = collectLeaves(win.root);
      const i = leaves.indexOf(activePaneId);
      const next = leaves[(i + delta + leaves.length) % leaves.length];
      if (!next) return;
      // As in tmux, going to another pane ends the zoom.
      if (win.zoomed) changeWindow(({ zoomed: _, ...w }) => w);
      focusPane(next);
    },
    [windows, activeWindowId, activePaneId, focusPane, changeWindow]
  );

  const closeWindow = useCallback(() => {
    const win = windows.find((w) => w.id === activeWindowId);
    if (win) collectLeaves(win.root).forEach(closePane);
  }, [windows, activeWindowId, closePane]);

  // ---- tmux prefix key handling ------------------------------------------
  handlersRef.current.onPrefixKey = (paneId, e) => {
    // Ctrl+B enters prefix mode.
    if (!prefixMode.current && e.ctrlKey && e.key === "b") {
      prefixMode.current = true;
      return false;
    }
    if (prefixMode.current) {
      // Shift on its own is on the way to % or ".
      if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return false;
      prefixMode.current = false;
      const k = e.key;
      // Twice sends one to the program.
      if (e.ctrlKey && k === "b") return true;
      if (e.ctrlKey && k.startsWith("Arrow")) {
        const by = k === "ArrowLeft" || k === "ArrowUp" ? -0.05 : 0.05;
        changeWindow((w) => ({ ...w, root: nudge(w.root, paneId, /Left|Right/.test(k) ? "v" : "h", by) }));
      } else if (k === "z") {
        changeWindow((w) => ({ ...w, zoomed: w.zoomed || w.root.kind === "pane" ? undefined : paneId }));
        // Moving it to another place of the page takes the keyboard from it.
        focusPane(paneId);
      } else if (k === "?") setKeyHelp(true);
      else if (k === "&") closeWindow();
      else if (k === "%") splitActive("v");
      else if (k === '"') splitActive("h");
      else if (k === "c") newWindow();
      else if (k === "x") closePane(paneId);
      else if (k === "o") moveFocus(1);
      else if (k === "n") cycleWindow(1);
      else if (k === "p") cycleWindow(-1);
      else if (k === "ArrowLeft" || k === "ArrowUp") moveFocus(-1);
      else if (k === "ArrowRight" || k === "ArrowDown") moveFocus(1);
      else if (/^[0-9]$/.test(k)) selectWindow(parseInt(k, 10));
      return false;
    }
    return true;
  };

  // ---- Editor + update handlers ------------------------------------------
  handlersRef.current.onEditor = (paneId, req) => setEditor({ paneId, req });
  handlersRef.current.onExit = (paneId) => closePane(paneId);
  handlersRef.current.onUpdate = () => {
    persist();
    setStatusTick((t) => t + 1);
  };
  handlersRef.current.onCommand = (line, success, cwd) => {
    recordCommand(line, success, cwd);
    noteRun(line, success, cwd);
  };
  handlersRef.current.onInput = () => onInput?.();

  const closeEditor = useCallback(
    (result: { saved: boolean; content: string }) => {
      if (!editor) return;
      const rt = runtimes.current.get(editor.paneId);
      let message = "";
      if (rt) {
        if (result.saved) {
          rt.session.saveEditorFile?.(editor.req.path, result.content);
          persist();
          const lc = result.content.split("\n").length;
          message =
            editor.req.editor === "vim"
              ? `"${editor.req.path}" ${lc}L, ${result.content.length}C written`
              : "";
        }
        rt.shell.resumeAfterEditor(message);
      }
      setEditor(null);
    },
    [editor, persist]
  );

  // ---- Tutorial command suggestions --------------------------------------
  useEffect(() => {
    if (commandToExecute && activePaneId) {
      runtimes.current.get(activePaneId)?.shell.setBuffer(commandToExecute);
      clearCommand();
    }
  }, [commandToExecute, activePaneId, clearCommand]);

  // ---- Rendering ----------------------------------------------------------
  const activeWindow = windows.find((w) => w.id === activeWindowId);
  const activeStatus = runtimes.current.get(activePaneId)?.session.getStatus() ?? "";

  // Only mark the active pane when there is more than one to tell apart.
  const multiPane = activeWindow ? collectLeaves(activeWindow.root).length > 1 : false;

  const renderNode = (node: PaneNode): React.ReactNode => {
    if (node.kind === "pane") {
      return (
        <PaneView
          key={node.id}
          paneId={node.id}
          active={multiPane && node.id === activePaneId}
          focused={node.id === activePaneId}
          runtimes={runtimes}
          onFocus={focusPane}
        />
      );
    }
    return <Split key={node.id} node={node} render={renderNode} onShare={(share) => changeWindow((w) => ({ ...w, root: setShare(w.root, node.id, share) }))} />;
  };

  const holdCtrl = (on: boolean) => {
    ctrlHeld.current = on;
    setCtrl(on);
  };

  const sendKeys = (data: string) => {
    const rt = runtimes.current.get(activePaneId);
    rt?.term.input(data, true);
  };

  return (
    <div className="relative flex flex-col h-full min-h-0 bg-terminal">
      <div className="flex flex-1 min-h-0 p-2 pr-1 gap-[3px]">
        {activeWindow ? renderNode(activeWindow.zoomed ? { kind: "pane", id: activeWindow.zoomed } : activeWindow.root) : null}
      </div>

      {/* Editor overlay */}
      {editor && <EditorOverlay request={editor.req} onClose={closeEditor} />}

      {keyHelp && (
        <KeyHelp
          onClose={() => {
            setKeyHelp(false);
            focusPane(activePaneId);
          }}
        />
      )}

      {/* tmux-style status bar */}
      <div className="flex items-center justify-between gap-3 h-6 px-2 text-xs font-mono bg-secondary text-muted-foreground border-t select-none">
        <span className="flex items-center gap-2 min-w-0">
          <span className="bg-primary text-primary-foreground font-semibold px-1.5 rounded-sm">
            {label}
          </span>
          {windows.map((w, i) => (
            <button
              key={w.id}
              onClick={() => selectWindow(i)}
              className={`px-1 rounded-sm transition-colors ${
                w.id === activeWindowId
                  ? "text-foreground"
                  : "hover:text-foreground"
              }`}
            >
              {i}:bash{w.id === activeWindowId ? "*" : ""}
              {w.zoomed ? "Z" : ""}
            </button>
          ))}
        </span>
        <span className="flex gap-3 truncate" data-tick={statusTick}>
          <span className="hidden sm:inline truncate">{activeStatus}</span>
          <span>{clock.toString().split(" ")[4]?.slice(0, 5)}</span>
        </span>
      </div>

      <KeyBar onKey={sendKeys} ctrl={ctrl} onCtrl={holdCtrl} />
    </div>
  );
};

// ---- Clipboard --------------------------------------------------------------

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Ctrl+C copies when text is selected and stops the command otherwise; Ctrl+V
 * pastes. Returns whether the key was for the clipboard, so the terminal
 * leaves it to the browser. On a Mac those are Cmd keys, which it already does.
 */
const clipboardKey = (term: Terminal, e: KeyboardEvent): boolean => {
  if (isMac || !e.ctrlKey || e.altKey || e.metaKey) return false;
  const key = e.key.toLowerCase();
  if (key === "v") return e.shiftKey || term.buffer.active.type === "normal";
  if (key !== "c" || (!e.shiftKey && !term.hasSelection())) return false;
  // Ctrl+Shift+C would open the developer tools.
  e.preventDefault();
  if (term.hasSelection()) navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
  term.clearSelection();
  return true;
};

// ---- Two halves and the border between them --------------------------------

interface SplitProps {
  node: Extract<PaneNode, { kind: "split" }>;
  render: (node: PaneNode) => React.ReactNode;
  onShare: (share: number) => void;
}

const Split: React.FC<SplitProps> = ({ node, render, onShare }) => {
  const box = useRef<HTMLDivElement>(null);
  const row = node.dir === "v";
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !box.current) return;
    const r = box.current.getBoundingClientRect();
    onShare(row ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height);
  };
  return (
    <div ref={box} className={`flex ${row ? "flex-row" : "flex-col"} flex-1 min-h-0 min-w-0`}>
      <div className="flex min-h-0 min-w-0" style={{ flex: `${node.share} 1 0` }}>
        {render(node.a)}
      </div>
      <div
        role="separator"
        aria-orientation={row ? "vertical" : "horizontal"}
        aria-label="Resize the panes"
        aria-valuenow={Math.round(node.share * 100)}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={drag}
        onDoubleClick={() => onShare(0.5)}
        className={`shrink-0 touch-none hover:bg-primary/40 transition-colors ${row ? "w-[5px] cursor-col-resize" : "h-[5px] cursor-row-resize"}`}
      />
      <div className="flex min-h-0 min-w-0" style={{ flex: `${1 - node.share} 1 0` }}>
        {render(node.b)}
      </div>
    </div>
  );
};

// ---- Single pane view -----------------------------------------------------

interface PaneViewProps {
  paneId: string;
  /** Draw the active-pane marker (only when the window is split). */
  active: boolean;
  /** The pane that receives keys; focusTerminal() looks for it. */
  focused: boolean;
  runtimes: React.MutableRefObject<Map<string, PaneRuntime>>;
  onFocus: (id: string) => void;
}

const PaneView: React.FC<PaneViewProps> = ({ paneId, active, focused, runtimes, onFocus }) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const rt = runtimes.current.get(paneId);
    const el = containerRef.current;
    if (!rt || !el) return;

    if (!rt.term.element) {
      // First mount: attach xterm to this container.
      rt.term.open(el);
      requestAnimationFrame(() => {
        try {
          rt.fit.fit();
        } catch {
          /* element not sized yet */
        }
        if (!rt.started) {
          rt.started = true;
          rt.shell.start();
          // Take the keyboard on load, unless a dialog (the first-visit
          // welcome) already has it: stealing focus would send its keys here.
          if (!document.querySelector('[role="dialog"][data-state="open"]')) {
            rt.term.focus();
          }
        }
      });
    } else if (rt.term.element.parentElement !== el) {
      // Re-parented by a layout change: move the existing xterm node instead
      // of re-opening it (xterm can only be opened once).
      el.appendChild(rt.term.element);
      requestAnimationFrame(() => {
        try {
          rt.fit.fit();
        } catch {
          /* ignore */
        }
      });
    }

    const ro = new ResizeObserver(() => {
      try {
        rt.fit.fit();
      } catch {
        /* ignore */
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId]);

  return (
    <div
      onMouseDown={() => onFocus(paneId)}
      data-pane-focused={focused || undefined}
      className={`flex-1 min-h-0 min-w-0 overflow-hidden rounded-sm pl-1 border-l-2 ${
        active ? "border-primary/60" : "border-transparent"
      }`}
    >
      <div ref={containerRef} className="w-full h-full" />
    </div>
  );
};
