/** What the kubelet of a node remembers about its pods, besides their status. */
import type { ContainerState } from "./types";

export type Terminated = NonNullable<ContainerState["terminated"]>;

export interface ProbeRun {
  /** When it is asked again. */
  due: number;
  good: number;
  bad: number;
  ok?: boolean;
}

export interface ContainerRun {
  /**
   * new: about to start. pulling: until `due`. pullBackoff, config, backoff:
   * waiting for the next try. exited: it ended a moment ago. done: for good.
   */
  step: "new" | "pulling" | "pullBackoff" | "config" | "running" | "exited" | "backoff" | "done";
  due: number;
  /** The image it runs, or that it tries to get. */
  image?: string;
  /** Container of the node's runtime, and the one before it (`kubectl logs --previous`). */
  id?: string;
  previous?: string;
  /** Pulls that failed in a row. */
  pulls: number;
  /** Times it was started again in a row: each wait is twice the last one. */
  crashes: number;
  /** Times it was started again, ever. */
  restarts: number;
  /** Why it waits, when it is not the usual reason. */
  waiting?: { reason: string; message?: string };
  /** When a wait that just began gets its other name (ErrImagePull -> ImagePullBackOff). */
  settles?: number;
  startedAt?: number;
  /** How it ended, and how the one before it did. */
  ended?: Terminated;
  last?: Terminated;
  probes: Record<string, ProbeRun>;
}

export interface PodRun {
  containers: Record<string, ContainerRun>;
  /** When its network and its volumes are ready, or tried again. */
  due?: number;
  /** Times its volumes could not be mounted. */
  tries?: number;
  /** Version of the ConfigMaps and Secrets in its volumes, by volume. */
  seen?: Record<string, string>;
  /** When what changed in them gets to the files. */
  refresh?: number;
  /** While it is being deleted: when it is over. */
  endAt?: number;
}

export const newRun = (): ContainerRun => ({ step: "new", due: 0, pulls: 0, crashes: 0, restarts: 0, probes: {} });
