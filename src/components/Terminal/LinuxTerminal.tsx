import React, { useCallback, useRef } from "react";
import { TerminalBase } from "./TerminalBase";
import { TmuxTerminal } from "./TmuxTerminal";
import { VirtualFileSystem } from "@/lib/vfs";
import { ShellSession } from "@/lib/ShellSession";
import { loadSaved, STORAGE_KEYS } from "./storage";
import type { EnvironmentTerminalProps } from "./types";

export const LinuxTerminal: React.FC<EnvironmentTerminalProps> = ({
  themeMode,
  accentHex,
  onInput,
}) => {
  // One VFS shared by every pane; loaded from localStorage if present.
  const vfsRef = useRef<VirtualFileSystem>();
  if (!vfsRef.current) {
    const stored = loadSaved(STORAGE_KEYS.linux);
    vfsRef.current = stored ? VirtualFileSystem.deserialize(stored) : new VirtualFileSystem();
  }

  const createSession = useCallback(() => new ShellSession(vfsRef.current!), []);
  const serialize = useCallback(() => vfsRef.current!.serialize(), []);

  return (
    <TerminalBase label="Linux terminal">
      <TmuxTerminal
        themeMode={themeMode}
        createSession={createSession}
        serialize={serialize}
        storageKey={STORAGE_KEYS.linux}
        accentHex={accentHex}
        label="linux"
        onInput={onInput}
      />
    </TerminalBase>
  );
};
