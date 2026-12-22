import React, { useCallback, useRef } from "react";
import { TerminalBase } from "./TerminalBase";
import { TmuxTerminal } from "./TmuxTerminal";
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";
import { loadSaved, STORAGE_KEYS } from "./storage";
import type { EnvironmentTerminalProps } from "./types";

export const DockerTerminal: React.FC<EnvironmentTerminalProps> = ({
  themeMode,
  accentHex,
  onInput,
}) => {
  // One Docker daemon state shared by every pane; persisted to localStorage.
  const engineRef = useRef<DockerEngine>();
  if (!engineRef.current) {
    const stored = loadSaved(STORAGE_KEYS.docker);
    engineRef.current = stored ? DockerEngine.deserialize(stored) : new DockerEngine();
  }

  const createSession = useCallback(() => new DockerSession(engineRef.current!), []);
  const serialize = useCallback(() => engineRef.current!.serialize(), []);

  return (
    <TerminalBase label="Docker terminal">
      <TmuxTerminal
        themeMode={themeMode}
        createSession={createSession}
        serialize={serialize}
        storageKey={STORAGE_KEYS.docker}
        accentHex={accentHex}
        label="docker"
        onInput={onInput}
      />
    </TerminalBase>
  );
};
