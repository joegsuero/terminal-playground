/** Everything that looks at the cluster and moves it towards what was asked for, in the order each round goes. */
import type { Controller } from "../Cluster";
import { kubelets } from "../kubelet";
import { daemonSets } from "./daemonSet";
import { deployments } from "./deployment";
import { endpoints } from "./endpoints";
import { apiService, mirrors, namespaces, ownerless } from "./lifecycle";
import { replicaSets } from "./replicaSet";
import { scheduler } from "./scheduler";

export const CONTROLLERS: Controller[] = [namespaces, ownerless, apiService, mirrors, deployments, replicaSets, daemonSets, scheduler, kubelets, endpoints];
