/** Everything that looks at the cluster and moves it towards what was asked for, in the order each round goes. */
import type { Controller } from "../Cluster";
import { kubelets } from "../kubelet";
import { autoscalers } from "./autoscaler";
import { daemonSets } from "./daemonSet";
import { deployments } from "./deployment";
import { endpoints } from "./endpoints";
import { ingresses } from "../ingress";
import { cronJobs, jobs } from "./job";
import { budgets } from "./budget";
import { apiService, mirrors, namespaces, ownerless, quotas } from "./lifecycle";
import { replicaSets } from "./replicaSet";
import { scheduler } from "./scheduler";
import { statefulSets } from "./statefulSet";
import { volumes } from "./volumes";

export const CONTROLLERS: Controller[] = [namespaces, ownerless, apiService, mirrors, autoscalers, deployments, replicaSets, daemonSets, statefulSets, cronJobs, jobs, volumes, scheduler, kubelets, endpoints, ingresses, quotas, budgets];
