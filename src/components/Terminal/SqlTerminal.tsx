import React, { useCallback, useRef } from "react";
import { TerminalBase } from "./TerminalBase";
import { TmuxTerminal } from "./TmuxTerminal";
import { createSqlHost } from "@/lib/pg/host";
import type { PgServer } from "@/lib/pg/server";
import { SqlSession } from "@/lib/SqlSession";
import { VirtualFileSystem } from "@/lib/vfs";
import { postgresServer } from "./postgres";
import { loadSaved, STORAGE_KEYS } from "./storage";
import type { EnvironmentTerminalProps } from "./types";

export const SqlTerminal: React.FC<EnvironmentTerminalProps> = ({
  themeMode,
  accentHex,
  onInput,
}) => {
  // One computer and one database server shared by every pane. The files are
  // persisted to localStorage, and the server keeps its databases by itself.
  const vfsRef = useRef<VirtualFileSystem>();
  const serverRef = useRef<PgServer>();
  if (!vfsRef.current) {
    const stored = loadSaved(STORAGE_KEYS.sql);
    vfsRef.current = stored ? VirtualFileSystem.deserialize(stored) : createSqlHost();
    serverRef.current = postgresServer();
  }

  const createSession = useCallback(() => new SqlSession(vfsRef.current!, serverRef.current!), []);
  const serialize = useCallback(() => vfsRef.current!.serialize(), []);

  return (
    <TerminalBase label="SQL terminal">
      <TmuxTerminal
        themeMode={themeMode}
        createSession={createSession}
        serialize={serialize}
        storageKey={STORAGE_KEYS.sql}
        accentHex={accentHex}
        label="sql"
        onInput={onInput}
      />
    </TerminalBase>
  );
};
