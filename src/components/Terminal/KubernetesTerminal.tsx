import React, { useCallback, useEffect, useRef } from "react";
import { TerminalBase } from "./TerminalBase";
import { TmuxTerminal } from "./TmuxTerminal";
import type { Cluster } from "@/lib/k8s/Cluster";
import { closeCluster, loadCluster, newCluster, openCluster, serializeCluster } from "@/lib/k8s/system";
import { KubernetesSession } from "@/lib/KubernetesSession";
import { loadSaved, STORAGE_KEYS } from "./storage";
import type { EnvironmentTerminalProps } from "./types";

export const KubernetesTerminal: React.FC<EnvironmentTerminalProps> = ({
  themeMode,
  accentHex,
  onInput,
}) => {
  // One cluster shared by every pane; persisted to localStorage.
  const clusterRef = useRef<Cluster>();
  if (!clusterRef.current) {
    const stored = loadSaved(STORAGE_KEYS.kubernetes);
    clusterRef.current = stored ? loadCluster(stored) : newCluster();
  }

  // Its pods and its clock go on by themselves while the environment is open.
  useEffect(() => {
    const cluster = clusterRef.current!;
    openCluster(cluster);
    return () => closeCluster(cluster);
  }, []);

  const createSession = useCallback(() => new KubernetesSession(clusterRef.current!), []);
  const serialize = useCallback(() => serializeCluster(clusterRef.current!), []);

  return (
    <TerminalBase label="Kubernetes terminal">
      <TmuxTerminal
        themeMode={themeMode}
        createSession={createSession}
        serialize={serialize}
        storageKey={STORAGE_KEYS.kubernetes}
        accentHex={accentHex}
        label="kubernetes"
        onInput={onInput}
      />
    </TerminalBase>
  );
};
