import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCluster, loadCluster, serializeCluster } from "@/lib/k8s/system";
import { clusterShell } from "./testShell";

let sh: ReturnType<typeof clusterShell>;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-01T10:00:30Z") });
  sh = clusterShell();
});
afterEach(() => {
  closeCluster(sh.cluster);
  vi.useRealTimers();
});
const run = (...args: Parameters<typeof sh.run>) => sh.run(...args);
const get = (what: string, path: string) => run(`kubectl get ${what} -o jsonpath='${path}'`).out;

describe("jobs", () => {
  it("run to the end, as many times and as many at once as they say", () => {
    sh.write("j.yaml", "apiVersion: batch/v1\nkind: Job\nmetadata: { name: j }\nspec:\n  completions: 5\n  parallelism: 2\n  template: { spec: { restartPolicy: Never, containers: [{ name: c, image: 'busybox:1.36', command: [sleep, '3'] }] } }");
    expect(run("kubectl apply -f j.yaml").out).toBe("job.batch/j created");
    let most = 0;
    for (let i = 0; i < 40; i++) {
      most = Math.max(most, Number(get("job j", "{.status.active}")));
      sh.pass(1);
    }
    expect(most).toBe(2);
    expect(run("kubectl get job j --no-headers").out).toMatch(/^j +Complete +5\/5 +\d+s +40s$/);
    expect(run("kubectl wait --for=condition=complete job/j").out).toBe("job.batch/j condition met");
    expect(run("kubectl delete job j").out).toBe('job.batch "j" deleted');
    expect(run("kubectl get pods").info).toBe("No resources found in default namespace.");
  });

  it("try again after a failure, each time later, and give up", () => {
    sh.write("j.yaml", "apiVersion: batch/v1\nkind: Job\nmetadata: { name: j }\nspec:\n  backoffLimit: 2\n  template: { spec: { restartPolicy: Never, containers: [{ name: c, image: 'busybox:1.36', command: ['false'] }] } }");
    run("kubectl apply -f j.yaml");
    sh.pass(8);
    expect(get("job j", "{.status.failed}")).toBe("1");
    sh.pass(60);
    expect(get("job j", "{.status.failed} {.status.conditions[?(@.type==\"Failed\")].reason}")).toBe("3 BackoffLimitExceeded");
    expect(run("kubectl apply -f j.yaml").out).toBe("job.batch/j unchanged");
    run("sed -i s/Never/Always/ j.yaml; kubectl delete job j");
    expect(run("kubectl apply -f j.yaml").err).toBe('The Job "j" is invalid: spec.template.spec.restartPolicy: Unsupported value: "Always": supported values: "OnFailure", "Never"');
  });

  it("start at their time, and only the last ones are kept", () => {
    run("kubectl create cronjob t --image=busybox:1.36 --schedule='*/2 * * * *' -- date");
    expect(run("kubectl create cronjob u --image=x --schedule='* *' -- date").err).toContain("spec.schedule: Invalid value");
    sh.pass(35);
    expect(run("kubectl get jobs").info).toBe("No resources found in default namespace.");
    sh.pass(600);
    expect(run("kubectl get jobs --no-headers | wc -l").out).toBe("3");
    expect(run("kubectl get cj t --no-headers").out).toMatch(/^t +\*\/2 \* \* \* \* +<none> +False +0 +\d+s +10m$/);
    expect(run("kubectl create job now --from=cronjob/t").out).toBe("job.batch/now created");
  });

  it("do not pile up after a long time away", () => {
    run("kubectl create cronjob t --image=busybox:1.36 --schedule='* * * * *' -- date");
    sh.pass(40);
    const json = serializeCluster(sh.cluster);
    closeCluster(sh.cluster);
    vi.setSystemTime(Date.now() + 86_400_000 * 3);
    sh = clusterShell(loadCluster(json));
    sh.pass(5);
    expect(run("kubectl get jobs --no-headers | wc -l").out).toBe("2");
  });
});

const SET = `apiVersion: v1
kind: Service
metadata: { name: db }
spec: { clusterIP: None, selector: { app: db }, ports: [{ port: 80 }] }
---
apiVersion: apps/v1
kind: StatefulSet
metadata: { name: db }
spec:
  serviceName: db
  replicas: 3
  selector: { matchLabels: { app: db } }
  template:
    metadata: { labels: { app: db } }
    spec: { containers: [{ name: n, image: "nginx:1.25", volumeMounts: [{ name: www, mountPath: /usr/share/nginx/html }] }] }
  volumeClaimTemplates: [{ metadata: { name: www }, spec: { accessModes: [ReadWriteOnce], resources: { requests: { storage: 1Gi } } } }]
`;

describe("stateful sets and volumes", () => {
  beforeEach(() => {
    sh.write("set.yaml", SET);
    run("kubectl apply -f set.yaml");
  });

  it("make pods in order, with names and volumes that stay", () => {
    sh.pass(4);
    expect(get("pods -l app=db", "{.items[*].metadata.name}")).toBe("db-0");
    run("kubectl rollout status sts/db");
    expect(get("pods -l app=db", "{.items[*].metadata.name}")).toBe("db-0 db-1 db-2");
    run("kubectl exec db-1 -- sh -c 'echo mine > /usr/share/nginx/html/index.html'");
    run("kubectl delete pod db-1");
    sh.pass(5);
    expect(run("kubectl exec db-0 -- curl -s db-1.db").out).toBe("mine");
    expect(get("pvc", "{.items[*].status.phase}")).toBe("Bound Bound Bound");
    expect(get("sc standard", "{.volumeBindingMode}")).toBe("WaitForFirstConsumer");
  });

  it("change from the last to the first, and shrink the same way", () => {
    run("kubectl rollout status sts/db");
    run("kubectl set image sts/db n=nginx:1.24");
    sh.pass(2);
    expect(get("pods -l app=db", "{.items[*].spec.containers[0].image}")).toBe("nginx:1.25 nginx:1.25 nginx:1.24");
    sh.pass(15);
    expect(get("pods -l app=db", "{.items[*].spec.containers[0].image}")).toBe("nginx:1.24 nginx:1.24 nginx:1.24");
    run("kubectl scale sts/db --replicas=1");
    sh.pass(8);
    expect(get("pods -l app=db", "{.items[*].metadata.name}")).toBe("db-0");
    expect(run("kubectl get pvc --no-headers | wc -l").out).toBe("3");
    expect(run("kubectl patch sts db -p '{\"spec\":{\"serviceName\":\"x\"}}'").err).toContain("updates to statefulset spec for fields other than");
  });

  it("keep a claim for as long as someone uses it", () => {
    run("kubectl rollout status sts/db");
    run("kubectl delete pvc www-db-0 --wait=false");
    expect(run("kubectl get pvc www-db-0 --no-headers").out).toMatch(/^www-db-0 +Terminating/);
    run("kubectl delete sts db; kubectl delete pvc --all");
    sh.pass(5);
    expect(run("kubectl get pv").info).toBe("No resources found");
  });
});

describe("volumes by hand", () => {
  it("are found by size, mode and class, and are not used again when they are released", () => {
    sh.write("v.yaml", `apiVersion: v1
kind: PersistentVolume
metadata: { name: disk }
spec: { capacity: { storage: 5Gi }, accessModes: [ReadWriteOnce], storageClassName: manual, hostPath: { path: /mnt/data } }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: big }
spec: { accessModes: [ReadWriteOnce], storageClassName: manual, resources: { requests: { storage: 10Gi } } }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: small }
spec: { accessModes: [ReadWriteOnce], storageClassName: manual, resources: { requests: { storage: 3Gi } } }
`);
    run("kubectl apply -f v.yaml");
    expect(get("pvc", "{.items[*].status.phase}")).toBe("Pending Bound");
    expect(run("kubectl describe pvc big | tail -1").out).toContain('storageclass.storage.k8s.io "manual" not found');
    run("kubectl delete pvc small");
    expect(get("pv disk", "{.status.phase}")).toBe("Released");
  });

  it("keep a pod waiting when its claim is not there", () => {
    run(`kubectl run p --image=nginx --overrides='{"spec":{"volumes":[{"name":"v","persistentVolumeClaim":{"claimName":"no"}}]}}'`);
    expect(run("kubectl describe pod p | tail -1").out).toContain('0/1 nodes are available: persistentvolumeclaim "no" not found. preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling.');
  });
});

describe("the autoscaler", () => {
  it("adds pods while there is work, and takes them away some minutes later", () => {
    run("kubectl create deployment web --image=nginx:1.25; kubectl set resources deploy web --requests=cpu=100m; kubectl expose deploy web --port=80");
    expect(run("kubectl autoscale deploy web --cpu-percent=50 --max=4").out).toBe("horizontalpodautoscaler.autoscaling/web autoscaled");
    expect(run("kubectl get hpa --no-headers").out).toMatch(/^web +Deployment\/web +cpu: <unknown>\/50% +1 +4 +1/);
    run("kubectl run load --image=busybox:1.36 -- sh -c 'while sleep 0.1; do wget -q -O- http://web > /dev/null; done'");
    sh.pass(90);
    expect(get("deploy web", "{.spec.replicas}")).toBe("4");
    expect(run("kubectl get events --field-selector reason=SuccessfulRescale -o jsonpath='{.items[0].message}'").out).toMatch(/^New size: \d; reason: cpu resource utilization \(percentage of request\) above target$/);
    run("kubectl delete pod load --force");
    sh.pass(120);
    expect(get("deploy web", "{.spec.replicas}")).toBe("4");
    sh.pass(300);
    expect(get("deploy web", "{.spec.replicas}")).toBe("1");
  });

  it("says what it is missing", () => {
    run("kubectl create deployment web --image=nginx:1.25; kubectl autoscale deploy web --max=3");
    sh.pass(40);
    expect(run("kubectl describe hpa web").out).toContain("missing request for cpu in container nginx of Pod web-");
    expect(run("kubectl autoscale deploy web").err).toContain("--max=MAXPODS is required and must be at least 1");
  });
});

describe("quotas", () => {
  it("stop what is too much", () => {
    sh.write("q.yaml", 'apiVersion: v1\nkind: ResourceQuota\nmetadata: { name: q }\nspec: { hard: { pods: "2" } }');
    run("kubectl apply -f q.yaml; kubectl create deployment web --image=nginx --replicas=3");
    expect(run("kubectl get quota --no-headers").out).toMatch(/^q +0s +pods: 2\/2/);
    expect(run("kubectl run p --image=nginx").err).toBe('Error from server (Forbidden): pods "p" is forbidden: exceeded quota: q, requested: pods=1, used: pods=2, limited: pods=2');
    expect(run("kubectl describe rs | tail -1").out).toMatch(/FailedCreate .*pods "web-\w+-\w{5}" is forbidden: exceeded quota: q/);
  });
});
