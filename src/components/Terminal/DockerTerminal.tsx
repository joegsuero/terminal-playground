import React, { useCallback, useRef } from "react";
import { TerminalBase } from "./TerminalBase";
import { TmuxTerminal } from "./TmuxTerminal";
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";
import type { EnvironmentTerminalProps } from "./types";

// v2: a fresh daemon starts empty, the way the lessons expect. v1 saves held
// demo containers that clashed with them, so they are dropped.
const STORAGE_KEY = "docker-engine-v2";
const LEGACY_KEYS = ["docker-engine-v1"];

export const DockerTerminal: React.FC<EnvironmentTerminalProps> = ({
  themeMode,
  accentHex,
  onInput,
}) => {
  // One Docker daemon state shared by every pane; persisted to localStorage.
  const engineRef = useRef<DockerEngine>();
  if (!engineRef.current) {
    if (typeof localStorage !== "undefined") LEGACY_KEYS.forEach((k) => localStorage.removeItem(k));
    const stored = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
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
        storageKey={STORAGE_KEY}
        accentHex={accentHex}
        label="docker"
        onInput={onInput}
      />
    </TerminalBase>
  );
};
