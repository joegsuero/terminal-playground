/** Looking after the cluster: nodes, budgets, who may do what, and quotas. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCluster } from "@/lib/k8s/system";
import { clusterShell, Typing } from "./testShell";

let sh: ReturnType<typeof clusterShell>;
const run = (line: string, typing?: Typing) => sh.run(line, typing);
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-01T10:00:00Z") });
  sh = clusterShell();
});
afterEach(() => {
  closeCluster(sh.cluster);
  vi.useRealTimers();
});
const NODE = "kind-control-plane";

describe("kubectl drain", () => {
  it("says which pods it cannot take away, and leaves the node cordoned", () => {
    run("kubectl run lone --image=nginx");
    const { out, err, code } = run(`kubectl drain ${NODE}`);
    expect(out).toBe(`node/${NODE} cordoned`);
    expect(err).toMatch(/^error: unable to drain node "kind-control-plane" due to error: \[cannot delete Pods that declare no controller \(use --force to override\): default\/lone, cannot delete DaemonSet-managed Pods/);
    expect(err).toContain(`There are pending nodes to be drained:\n ${NODE}\n`);
    expect(code).toBe(1);
    expect(run("kubectl get nodes --no-headers").out).toContain("Ready,SchedulingDisabled");
    expect(run(`kubectl uncordon ${NODE}`).out).toBe(`node/${NODE} uncordoned`);
  });

  it("evicts the rest, which wait for a node, and names stop working without CoreDNS", () => {
    run("kubectl create deployment web --image=nginx && kubectl expose deployment web --port=80 && kubectl run look --image=busybox -- sleep 9999");
    sh.pass(5);
    expect(run("kubectl exec look -- wget -qO- web").out).toContain("nginx");
    const { out, info } = run(`kubectl drain ${NODE} --ignore-daemonsets --delete-emptydir-data --force --pod-selector='run!=look'`);
    expect(info).toContain("Warning: ignoring DaemonSet-managed Pods: kube-system/kindnet-");
    expect(out).toMatch(/evicting pod default\/web-[^]*pod\/web-\S+ evicted[^]*node\/kind-control-plane drained$/);
    expect(run("kubectl get pods -l app=web --no-headers").out).toContain("Pending");
    expect(run("kubectl describe pod -l app=web | tail -1").out).toContain("1 node(s) were unschedulable");
    expect(run("kubectl exec look -- wget -qO- web").err).toContain("wget: bad address 'web'");
    run(`kubectl uncordon ${NODE}`);
    sh.pass(8);
    expect(run("kubectl exec look -- wget -qO- web").out).toContain("nginx");
  });

  it("waits for a budget", () => {
    run("kubectl create deployment web --image=nginx --replicas=2 && kubectl create pdb web --selector=app=web --min-available=1");
    sh.pass(5);
    expect(run("kubectl get pdb web --no-headers").out).toMatch(/^web +1 +N\/A +1 +5s$/);
    const { info, err } = run(`kubectl drain ${NODE} --ignore-daemonsets --delete-emptydir-data --timeout=3s`);
    expect(info).toContain("(will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.");
    expect(err).toContain("global timeout reached: 3s");
    expect(run("kubectl get pods --no-headers | sort -k3 | awk '{print $3}'").out).toBe("Pending\nRunning");
  });
});

describe("roles", () => {
  const who = "--as=system:serviceaccount:default:reader";
  beforeEach(() => {
    run("kubectl create serviceaccount reader && kubectl create role pod-reader --verb=get,list --resource=pods,deployments.apps --verb=watch && kubectl create rolebinding read --role=pod-reader --serviceaccount=default:reader");
  });

  it("decide what someone may do", () => {
    expect(run(`kubectl auth can-i list pods ${who}`)).toMatchObject({ out: "yes", code: 0 });
    expect(run(`kubectl auth can-i delete pods ${who}`)).toMatchObject({ out: "no", code: 1 });
    expect(run(`kubectl auth can-i list pods -n kube-system ${who}`).out).toBe("no");
    expect(run("kubectl auth can-i delete nodes").out).toBe("yes");
    expect(run(`kubectl auth can-i --list ${who}`).out).toMatch(/^deployments\.apps +\[\] +\[\] +\[get list watch\]$/m);
    expect(run(`kubectl get secrets ${who}`).err).toBe('Error from server (Forbidden): secrets is forbidden: User "system:serviceaccount:default:reader" cannot list resource "secrets" in API group "" in the namespace "default"');
    expect(run(`kubectl get pods ${who}`).info).toContain("No resources found in default namespace.");
    run("kubectl create clusterrolebinding all --clusterrole=view --serviceaccount=default:reader");
    expect(run(`kubectl auth can-i list services -n kube-system ${who}; kubectl auth can-i get secrets ${who}`).out).toBe("yes\nno");
    expect(run(`kubectl auth whoami ${who}`).out).toContain("[system:serviceaccounts system:serviceaccounts:default system:authenticated]");
  });

  it("are written and shown as the real ones", () => {
    expect(run("kubectl create role x --verb=get --resource=pods,deployments.apps,pods/log --dry-run=client -o yaml").out).toBe(`apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  creationTimestamp: null
  name: x
rules:
- apiGroups:
  - ""
  resources:
  - pods
  - pods/log
  verbs:
  - get
- apiGroups:
  - apps
  resources:
  - deployments
  verbs:
  - get`);
    expect(run("kubectl get rolebinding read -o wide --no-headers").out).toMatch(/^read +Role\/pod-reader +\d+s +default\/reader$/);
    expect(run("kubectl describe rolebinding read").out).toBe("Name:         read\nLabels:       <none>\nAnnotations:  <none>\nRole:\n  Kind:  Role\n  Name:  pod-reader\nSubjects:\n  Kind            Name    Namespace\n  ----            ----    ---------\n  ServiceAccount  reader  default");
    expect(run("kubectl create rolebinding y --user=ana").err).toBe("error: exactly one of clusterrole or role must be specified");
    expect(run("kubectl create role y --verb=get").err).toBe("error: at least one resource must be specified");
  });
});

describe("the other things kubectl create makes", () => {
  it("quotas, priorities and secrets of two more types", () => {
    expect(run("kubectl create quota small --hard=pods=1").out).toBe("resourcequota/small created");
    run("kubectl run a --image=nginx");
    expect(run("kubectl run b --image=nginx").err).toBe('Error from server (Forbidden): pods "b" is forbidden: exceeded quota: small, requested: pods=1, used: pods=1, limited: pods=1');
    expect(run("kubectl create priorityclass high --value=1000 && kubectl get pc high --no-headers").out).toMatch(/created\nhigh +1000 +false/);
    sh.write("tls.crt", "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n");
    sh.write("tls.key", "-----BEGIN PRIVATE " + "KEY-----\nMIIB\n-----END PRIVATE KEY-----\n");
    run("kubectl create secret tls cert --cert=tls.crt --key=tls.key");
    expect(run("kubectl get secret cert --no-headers").out).toMatch(/^cert +kubernetes\.io\/tls +2 /);
    expect(run("kubectl create secret tls other --cert=kind.yaml --key=tls.key").err).toBe("error: tls: failed to find any PEM data in certificate input");
    run("kubectl create secret docker-registry hub --docker-username=me --docker-password=pw");
    expect(run("kubectl get secret hub -o jsonpath='{.data.\\.dockerconfigjson}' | base64 -d").out).toBe('{"auths":{"https://index.docker.io/v1/":{"username":"me","password":"pw","auth":"bWU6cHc="}}}');
  });

  it("says what is not here, and what to do instead", () => {
    expect(run("kubectl debug x")).toMatchObject({ err: "", code: 1 });
    expect(run("kubectl debug x").note).toContain("kubectl run -it --rm look --image=busybox -- sh");
    expect(run("kubectl proxy").note).toContain("kubectl port-forward");
  });
});
