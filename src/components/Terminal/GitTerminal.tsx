import React, { useCallback, useRef } from "react";
import { TerminalBase } from "./TerminalBase";
import { TmuxTerminal } from "./TmuxTerminal";
import { createGitHost, GIT_HOSTNAME, GIT_INTRO } from "@/lib/git/host";
import { VirtualFileSystem } from "@/lib/vfs";
import { ShellSession } from "@/lib/ShellSession";
import { loadSaved, STORAGE_KEYS } from "./storage";
import type { EnvironmentTerminalProps } from "./types";

export const GitTerminal: React.FC<EnvironmentTerminalProps> = ({
  themeMode,
  accentHex,
  onInput,
}) => {
  // One VFS shared by every pane; loaded from localStorage if present.
  const vfsRef = useRef<VirtualFileSystem>();
  if (!vfsRef.current) {
    const stored = loadSaved(STORAGE_KEYS.git);
    vfsRef.current = stored ? VirtualFileSystem.deserialize(stored) : createGitHost();
  }

  const createSession = useCallback(() => new ShellSession(vfsRef.current!, { hostname: GIT_HOSTNAME, gitPrompt: true, intro: GIT_INTRO }), []);
  const serialize = useCallback(() => vfsRef.current!.serialize(), []);

  return (
    <TerminalBase label="Git terminal">
      <TmuxTerminal
        themeMode={themeMode}
        createSession={createSession}
        serialize={serialize}
        storageKey={STORAGE_KEYS.git}
        accentHex={accentHex}
        label="git"
        onInput={onInput}
      />
    </TerminalBase>
  );
};
