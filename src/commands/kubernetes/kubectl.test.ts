import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KubernetesSession } from "@/lib/KubernetesSession";
import { closeCluster, loadCluster, serializeCluster } from "@/lib/k8s/system";
import { align } from "./format";
import { jsonpath } from "./jsonpath";
import { clusterShell } from "./testShell";

let sh: ReturnType<typeof clusterShell>;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-01T10:00:00Z") });
  sh = clusterShell();
});
afterEach(() => {
  closeCluster(sh.cluster);
  vi.useRealTimers();
});

const run = (...args: Parameters<typeof sh.run>) => sh.run(...args);
const web = () => {
  run("kubectl apply -f manifests/deployment.yaml -f manifests/service.yaml");
  sh.pass(6);
};
/** The first pod of an app. */
const pod = (app: string) => run(`kubectl get pods -l app=${app} -o jsonpath='{.items[0].metadata.name}'`).out;

describe("the session", () => {
  it("is a shell with kubectl, k, manifests and an access to the cluster", () => {
    expect(run("pwd; ls -A; ls manifests; alias k").out).toBe("/home/user\n.bash_history\n.bashrc\n.kube\napp\nkind.yaml\nmanifests\nconfig.yaml\ndeployment.yaml\ningress.yaml\npod.yaml\nprobes.yaml\nservice.yaml\nstatefulset.yaml\nalias k='kubectl'");
    expect(run("k get nodes --no-headers | awk '{print $1, $2}'").out).toBe("kind-control-plane Ready");
    expect(run("which kubectl").out).toBe("/usr/bin/kubectl");
    expect(sh.s.getStatus()).toBe("0/0 pods running");
  });

  it("has Docker too, and its images are on the node", () => {
    run("docker build -t mine:1 app");
    run("kubectl run mine --image=mine:1");
    sh.pass(3);
    expect(run("kubectl exec mine -- wget -qO- localhost:3000").out).toBe("Hello from my-app!");
    expect(run("docker ps -q").out).toBe("");
  });

  it("is saved, small, and goes on", () => {
    web();
    const json = serializeCluster(sh.cluster);
    expect(json.length).toBeLessThan(300_000);
    closeCluster(sh.cluster);
    sh = clusterShell(loadCluster(json));
    expect(run("kubectl get deploy web --no-headers").out).toMatch(/^web +3\/3 +3 +3 /);
  });

  it("completes commands, kinds, names, containers and options", () => {
    web();
    const options = (line: string) => sh.s.complete(line).options;
    expect(options("kubectl desc")).toEqual(["describe"]);
    expect(options("kubectl get dep")).toEqual(["deployments"]);
    expect(options("k rollout st")).toEqual(["status"]);
    expect(options("kubectl describe deploy w")).toEqual(["web"]);
    expect(options("kubectl logs web")).toHaveLength(3);
    expect(options("kubectl -n kube-system logs et")).toEqual(["etcd-kind-control-plane"]);
    expect(options("kubectl get pods --all")).toEqual(["--all-namespaces"]);
    expect(options("kubectl get pods -n kube-s")).toEqual(["kube-system"]);
    expect(options("kubectl apply -f man")).toEqual(["manifests/"]);
    expect(options("kubectl delete deploy/")).toEqual(["deploy/web"]);
  });

  it("says when there is no cluster to talk to", () => {
    run("mv .kube/config .kube/other");
    expect(run("kubectl get pods")).toMatchObject({ code: 1, err: expect.stringContaining("The connection to the server localhost:8080 was refused - did you specify the right host or port?") });
    expect(run("KUBECONFIG=.kube/other kubectl get ns --no-headers | wc -l").out).toBe("6");
    expect(run("kubectl version --client").out).toBe("Client Version: v1.31.0\nKustomize Version: v5.4.2");
  });
});

describe("its pages", () => {
  it("man, help and whatis know kubectl", () => {
    expect(run("man kubectl | head -4").out).toMatch(/^kubectl: control the Kubernetes cluster\n\nUSAGE\n {4}kubectl COMMAND/);
    expect(run("help kubectl").out).toContain("describe TYPE NAME");
    expect(run("whatis kubectl").out).toContain("kubectl (1)");
    expect(run("help").out).toContain("cordon          Mark node as unschedulable");
  });
});

describe("kubectl get", () => {
  it("lists in every format", () => {
    web();
    expect(run("kubectl get deploy").out).toBe("NAME   READY   UP-TO-DATE   AVAILABLE   AGE\nweb    3/3     3            3           6s");
    expect(run("kubectl get deploy web -o name").out).toBe("deployment.apps/web");
    expect(run("kubectl get deploy web -o wide").out.split("\n")[0]).toBe("NAME   READY   UP-TO-DATE   AVAILABLE   AGE   CONTAINERS   IMAGES       SELECTOR");
    expect(run("kubectl get deploy -o jsonpath='{.items[*].spec.replicas}'").out).toBe("3");
    expect(run("kubectl get deploy web -o json | grep image\\\"").out.trim()).toBe('"image": "nginx:1.25",');
    expect(run("kubectl get pods -o custom-columns=APP:.metadata.labels.app,X:.spec.nothing --no-headers | sort -u").out).toBe("web   <none>");
    expect(run("kubectl get pods -l app=web,pod-template-hash --no-headers | wc -l").out).toBe("3");
    expect(run("kubectl get pods -l 'app notin (web)'").info).toBe("No resources found in default namespace.");
    expect(run("kubectl get svc,deploy -o name").out).toBe("service/kubernetes\nservice/web\ndeployment.apps/web");
    expect(run("kubectl get pods -A --sort-by=.metadata.name --no-headers | head -1").out).toMatch(/^default|^kube-system +coredns/);
    expect(run("kubectl get all").out).toMatch(/^NAME[\s\S]*pod\/web-[\s\S]*\n\nNAME[\s\S]*service\/web[\s\S]*\n\nNAME[\s\S]*deployment\.apps\/web[\s\S]*\n\nNAME[\s\S]*replicaset\.apps\/web-/);
    expect(run("kubectl get pods -o yaml | head -3").out).toBe("apiVersion: v1\nitems:\n- apiVersion: v1");
  });

  it("watches until Ctrl+C", () => {
    const { out } = run("kubectl get pods -w", { limit: 8, meanwhile: () => sh.s.fork().execute("kubectl run a --image=nginx:1.25") });
    const rows = out.split("\n").map((l) => l.split(/ +/).slice(0, 4).join(" "));
    expect(rows).toEqual(["NAME READY STATUS RESTARTS", "a 0/1 Pending 0", "a 0/1 Pending 0", "a 0/1 ContainerCreating 0", "a 0/1 ContainerCreating 0", "a 1/1 Running 0"]);
  });

  it("explains what is wrong", () => {
    expect(run("kubectl get pods x")).toMatchObject({ err: 'Error from server (NotFound): pods "x" not found', code: 1 });
    expect(run("kubectl get pods x --ignore-not-found")).toMatchObject({ err: "", code: 0 });
    expect(run("kubectl get things").err).toBe('error: the server doesn\'t have a resource type "things"');
    expect(run("kubectl get pods -o table").err).toContain('error: unable to match a printer suitable for the output format "table", allowed formats are: ');
    expect(run("kubectl get pods -n").err).toBe("error: flag needs an argument: 'n' in -n\nSee 'kubectl get --help' for usage.");
    expect(run("kubectl get pods --color").err).toBe("error: unknown flag: --color\nSee 'kubectl get --help' for usage.");
    expect(run("kubectl get pod/a svc").err).toContain("error: there is no need to specify a resource type as a separate argument");
    expect(run("kubectl gett pods").err).toBe('error: unknown command "gett" for "kubectl"\n\nDid you mean this?\n\tget\n\tset');
    expect(run("kubectl get pods --token=x").note).toContain("does not simulate it");
    expect(run("kubectl plugin list").note).toContain("does not simulate it");
    expect(run("kubectl get").err).toContain("You must specify the type of resource to get.");
  });
});

describe("kubectl apply, create and delete", () => {
  const manifest = (more = "") => `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c\ndata:\n  a: "1"\n${more}`;

  it("tells created, configured and unchanged, and takes out what left the file", () => {
    sh.write("c.yaml", manifest('  b: "2"\n'));
    expect(run("kubectl apply -f c.yaml").out).toBe("configmap/c created");
    expect(run("kubectl apply -f c.yaml").out).toBe("configmap/c unchanged");
    run(`kubectl patch cm c -p '{"data":{"other":"x"}}'`);
    sh.write("c.yaml", manifest());
    expect(run("kubectl apply -f c.yaml").out).toBe("configmap/c configured");
    expect(run("kubectl get cm c -o jsonpath='{.data}'").out).toBe('{"a":"1","other":"x"}');
  });

  it("reads folders, standard input and several documents", () => {
    run("mkdir four && cp manifests/{config,deployment,pod,service}.yaml four");
    expect(run("kubectl apply -f four").out).toBe("configmap/greeting created\npod/greeter created\ndeployment.apps/web created\npod/hello created\nservice/web created");
    expect(run("kubectl delete -f four --wait=false").out).toBe('configmap "greeting" deleted\npod "greeter" deleted\ndeployment.apps "web" deleted\npod "hello" deleted\nservice "web" deleted');
    expect(run(`kubectl create -f - <<EOF\n${manifest()}EOF`).out).toBe("configmap/c created");
    expect(run(`kubectl create -f - <<EOF\n${manifest()}EOF`).err).toBe('Error from server (AlreadyExists): error when creating "STDIN": configmaps "c" already exists');
    expect(run("kubectl apply -f .kube").err).toBe("error: error reading [.kube]: recognized file extensions are [.json .yaml .yml]");
  });

  it("finds the mistakes of a manifest", () => {
    const apply = (text: string) => {
      sh.write("m.yaml", text);
      const { err, code } = run("kubectl apply -f m.yaml");
      expect(code).toBe(1);
      return err;
    };
    const deployment = (spec: string) => `apiVersion: apps/v1\nkind: Deployment\nmetadata: { name: d }\nspec:\n${spec}`;
    expect(apply(deployment("  replica: 2\n  selector: { matchLabels: { a: b } }\n  template: { metadata: { labels: { a: b } }, spec: { containers: [{ name: c, image: x }] } }"))).toBe('Error from server (BadRequest): error when creating "m.yaml": Deployment in version "v1" cannot be handled as a Deployment: strict decoding error: unknown field "spec.replica"');
    expect(apply(deployment("  replicas: two\n  selector: { matchLabels: { a: b } }\n  template: { metadata: { labels: { a: b } }, spec: { containers: [{ name: c, image: x }] } }"))).toContain("json: cannot unmarshal string into Go struct field DeploymentSpec.spec.replicas of type int32");
    expect(apply(deployment("  selector: { matchLabels: { a: b } }\n  template: { metadata: { labels: { a: c } }, spec: { containers: [{ name: c, image: x }] } }"))).toBe('The Deployment "d" is invalid: spec.template.metadata.labels: Invalid value: map[string]string{"a":"c"}: `selector` does not match template `labels`');
    expect(apply("apiVersion: v1\nkind: Deployment\nmetadata: { name: d }")).toBe('error: resource mapping not found for name: "d" namespace: "" from "m.yaml": no matches for kind "Deployment" in version "v1"\nensure CRDs are installed first');
    expect(apply("apiVersion: v1\nkind: Pod\nmetadata:\n  name: x\n spec: 1")).toMatch(/^error: error parsing m\.yaml: error converting YAML to JSON: yaml: line \d: /);
    expect(apply("apiVersion: v1\nkind: Pod\nmetadata: { name: x }\nspec: { containers: [{ name: c, image: nginx, env: [{ name: PORT, value: 80 }] }] }")).toContain("json: cannot unmarshal number into Go struct field");
    expect(apply("kind: Pod")).toContain("error validating data: apiVersion not set");
    expect(run("kubectl apply -f nothing.yaml").err).toBe('error: the path "nothing.yaml" does not exist');
    expect(run("kubectl apply").err).toBe("error: must specify one of -f and -k");
    sh.write("n.yaml", "apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: { name: n }\nspec: { podSelector: {} }");
    expect(run("kubectl apply -f n.yaml")).toMatchObject({ code: 1, out: "", note: expect.stringContaining("NetworkPolicy") });
  });

  it("does not change what cannot change", () => {
    web();
    run("sed -i 's/app: web/app: other/' manifests/deployment.yaml");
    expect(run("kubectl apply -f manifests/deployment.yaml").err).toContain("spec.selector: Invalid value");
    expect(run("kubectl apply -f manifests/deployment.yaml").err).toContain("field is immutable");
  });

  it("shows the difference before applying it", () => {
    web();
    run("sed -i 's/replicas: 3/replicas: 5/' manifests/deployment.yaml");
    const { out, code } = run("kubectl diff -f manifests/deployment.yaml");
    expect(code).toBe(1);
    expect(out).toContain("-  replicas: 3\n+  replicas: 5");
    // A manifest of --dry-run -o yaml has empty fields, which are no change either.
    run("kubectl create deployment gen --image=nginx --dry-run=client -o yaml > gen.yaml; kubectl apply -f gen.yaml");
    expect(run("kubectl diff -f gen.yaml")).toMatchObject({ code: 0, out: "" });
    expect(run("kubectl apply -f gen.yaml; kubectl get rs -l app=gen --no-headers | wc -l").out).toBe("deployment.apps/gen unchanged\n1");
    expect(run("kubectl diff -f manifests/service.yaml")).toMatchObject({ code: 0, out: "" });
  });

  it("writes manifests with --dry-run", () => {
    run("kubectl create deployment d --image=nginx:1.25 --port=80 --dry-run=client -o yaml > d.yaml");
    expect(run("cat d.yaml").out).toBe(`apiVersion: apps/v1
kind: Deployment
metadata:
  creationTimestamp: null
  labels:
    app: d
  name: d
spec:
  replicas: 1
  selector:
    matchLabels:
      app: d
  strategy: {}
  template:
    metadata:
      creationTimestamp: null
      labels:
        app: d
    spec:
      containers:
      - image: nginx:1.25
        name: nginx
        ports:
        - containerPort: 80
        resources: {}
status: {}`);
    expect(run("kubectl apply -f d.yaml").out).toBe("deployment.apps/d created");
    expect(run("kubectl create ns x --dry-run=client").out).toBe("namespace/x created (dry run)");
    expect(run("kubectl run p --image=nginx --dry-run=client -o yaml").out).toContain("  dnsPolicy: ClusterFirst\n  restartPolicy: Always\nstatus: {}");
    expect(run("kubectl create svc clusterip s --tcp=80:8080 --dry-run=client -o jsonpath='{.spec.ports[0]}'").out).toBe('{"name":"80-8080","port":80,"protocol":"TCP","targetPort":8080}');
  });

  it("makes ConfigMaps and Secrets from values, files and folders", () => {
    run("mkdir conf; echo one > conf/a.txt; printf 'X=1\\n# no\\nY=2\\n' > vars.env");
    run("kubectl create configmap c --from-literal=k=v --from-file=conf --from-file=named=conf/a.txt");
    expect(run("kubectl get cm c -o jsonpath='{.data}'").out).toBe('{"a.txt":"one\\n","k":"v","named":"one\\n"}');
    run("kubectl create secret generic s --from-env-file=vars.env");
    expect(run("kubectl get secret s -o jsonpath='{.data.X}'").out).toBe("MQ==");
    expect(run("kubectl create cm d --from-literal=k").err).toBe("error: invalid literal source k, expected key=value");
    expect(run("kubectl create cm").err).toBe("error: exactly one NAME is required, got 0\nSee 'kubectl create configmap -h' for help and examples");
    expect(run("kubectl create thing x").err).toContain("error: Unexpected args: [thing x]");
  });

  it("deletes, waits, and asks for a name", () => {
    run("kubectl run a --image=nginx:1.25; kubectl run b --image=busybox:1.36 -- sleep 1000");
    sh.pass(5);
    expect(run("kubectl delete pod").err).toBe("error: resource(s) were provided, but no name was specified");
    const before = Date.now();
    expect(run("kubectl delete pod a").out).toBe('pod "a" deleted');
    expect(Date.now() - before).toBeLessThan(3000);
    expect(run("kubectl delete pod b --force").out).toBe('pod "b" force deleted');
    expect(run("kubectl delete pods --all").info).toBe("No resources found");
    expect(run("kubectl delete ns default").err).toBe('Error from server (Forbidden): namespaces "default" is forbidden: this namespace may not be deleted');
    run("kubectl create cm c");
    expect(run("kubectl delete cm c -i", { keys: ["n"] }).out).toContain("deletion is cancelled");
    expect(run("kubectl delete cm c x")).toMatchObject({ out: 'configmap "c" deleted', err: 'Error from server (NotFound): configmaps "x" not found', code: 1 });
  });
});

describe("kubectl run, exec, logs and cp", () => {
  it("runs a program in front of you and cleans up", () => {
    web();
    const r = run("kubectl run tmp --rm -it --image=busybox:1.36 --restart=Never -- wget -qO- web | head -1");
    expect(r.out).toContain("<!DOCTYPE html>");
    const shell = run("kubectl run tmp --rm -it --image=busybox:1.36 --restart=Never -- sh", { limit: 6 });
    expect(shell.info).toContain("If you don't see a command prompt, try pressing enter.");
    expect(run("exit").out).toContain('pod "tmp" deleted');
    expect(run("kubectl run x --rm --image=nginx").err).toBe("error: --rm should only be used for attached containers");
    expect(run("kubectl run x").err).toBe('error: required flag(s) "image" not set');
  });

  it("opens a shell inside, whose status is the one of kubectl", () => {
    web();
    const name = pod("web");
    sh.s.execute(`kubectl exec -it ${name} -- bash`);
    // eslint-disable-next-line no-control-regex
    expect(sh.s.prompt().replace(/\x1b\[[0-9;]*m/g, "")).toBe(`root@${name}:/# `);
    expect(sh.s.getStatus()).toBe(`inside ${name}`);
    expect(sh.s.execute("hostname").lines[0].content).toBe(name);
    expect(sh.s.execute("echo $KUBERNETES_SERVICE_HOST; cat /var/run/secrets/kubernetes.io/serviceaccount/namespace").lines.map((l) => l.content).join(" ")).toContain("10.96.0.1 default");
    sh.s.execute("exit");
    expect(sh.s.getStatus()).toBe("3/3 pods running");
  });

  it("runs single commands, and tells how they ended", () => {
    web();
    expect(run("kubectl exec deploy/web -- nginx -v").code).toBe(0);
    expect(run("kubectl exec deploy/web -- sh -c 'exit 4'")).toMatchObject({ code: 4, err: "command terminated with exit code 4" });
    expect(run("kubectl exec deploy/web -- nothing")).toMatchObject({ code: 1, err: expect.stringContaining('exec: "nothing": executable file not found in $PATH') });
    expect(run("kubectl exec deploy/web").err).toBe("error: you must specify at least one command for the container");
    expect(run("echo typed | kubectl exec -i deploy/web -- cat").out).toBe("typed");
    expect(run("kubectl exec -n kube-system etcd-kind-control-plane -- sh").err).toContain('exec: "sh": executable file not found in $PATH');
  });

  it("prints logs: the last lines, the ones before a crash, and the ones to come", () => {
    run("kubectl run a --image=busybox:1.36 -- sh -c 'for i in 1 2 3 4 5; do echo n$i; sleep 2; done; exit 1'");
    expect(run("kubectl logs a").err).toBe('Error from server (BadRequest): container "a" in pod "a" is waiting to start: ContainerCreating');
    sh.pass(3);
    expect(run("kubectl logs -f a", { limit: 20 }).out).toBe("n1\nn2\nn3\nn4\nn5");
    sh.pass(4);
    expect(run("kubectl logs a -p --tail=2").out).toBe("n4\nn5");
    expect(run("kubectl logs a -c x").err).toBe("error: container x is not valid for pod a");
    expect(run("kubectl logs a --since=x").err).toContain('invalid argument "x" for "--since" flag');
    run("kubectl run ok --image=nginx:1.25");
    sh.pass(4);
    expect(run("kubectl logs ok -p").err).toBe('Error from server (BadRequest): previous terminated container "ok" in pod "ok" not found');
  });

  it("chooses a container, and says which", () => {
    sh.write("two.yaml", "apiVersion: v1\nkind: Pod\nmetadata: { name: two }\nspec:\n  containers:\n  - { name: app, image: 'nginx:1.25' }\n  - { name: side, image: 'busybox:1.36', command: [sh, -c, 'echo side; wget -qO- localhost | head -1; sleep 1000'] }\n");
    run("kubectl apply -f two.yaml");
    sh.pass(8);
    expect(run("kubectl logs two -c side").out).toBe("side\n<!DOCTYPE html>");
    expect(run("kubectl exec two -- hostname").info).toBe('Defaulted container "app" out of: app, side');
    expect(run("kubectl logs two --all-containers --prefix").out).toContain("[pod/two/side] side");
    expect(run("kubectl get pod two --no-headers").out).toMatch(/^two +2\/2 +Running/);
  });

  it("copies files both ways", () => {
    web();
    const name = pod("web");
    run("echo '<h1>mine</h1>' > page.html");
    run(`kubectl cp page.html ${name}:/usr/share/nginx/html/index.html`);
    expect(run(`kubectl exec ${name} -- curl -s localhost`).out).toBe("<h1>mine</h1>");
    run(`kubectl cp ${name}:/usr/share/nginx/html back`);
    expect(run("ls back").out).toBe("50x.html\nindex.html");
    expect(run(`kubectl cp nothing ${name}:/tmp`).err).toBe("error: nothing doesn't exist in local filesystem");
  });
});

describe("kubectl port-forward", () => {
  it("answers in another pane while it is there", () => {
    web();
    const other = new KubernetesSession(sh.cluster);
    let got = "";
    const { out } = run("kubectl port-forward svc/web 8080:80", { limit: 3, meanwhile: () => (got = other.execute("curl -s localhost:8080").lines.map((l) => l.content).join("\n")) });
    expect(got).toContain("Welcome to nginx!");
    expect(out).toBe("Forwarding from 127.0.0.1:8080 -> 80\nForwarding from [::1]:8080 -> 80\nHandling connection for 8080");
    expect(run("curl localhost:8080").err).toContain("Failed to connect");
    expect(run("kubectl port-forward svc/web 8080:81").err).toBe("error: Service web does not have a service port 81");
  });

  it("loses the connection when nobody listens there", () => {
    web();
    const other = new KubernetesSession(sh.cluster);
    const r = run("kubectl port-forward deploy/web 9000:81", { meanwhile: () => void other.execute("curl -s localhost:9000") });
    expect(r.info).toContain("connect: connection refused");
    expect(r.err).toBe("error: lost connection to pod");
  });
});

describe("kubectl rollout, scale and set", () => {
  it("goes to a new version, and back", () => {
    web();
    run("kubectl annotate deploy/web kubernetes.io/change-cause=first");
    expect(run("kubectl set image deploy/web nginx=nginx:1.24").out).toBe("deployment.apps/web image updated");
    const { out } = run("kubectl rollout status deploy/web");
    expect(out.split("\n")[0]).toBe('Waiting for deployment "web" rollout to finish: 1 out of 3 new replicas have been updated...');
    expect(out.split("\n").pop()).toBe('deployment "web" successfully rolled out');
    expect(run("kubectl rollout history deploy/web").out).toBe("deployment.apps/web \nREVISION  CHANGE-CAUSE\n1         first\n2         first\n");
    expect(run("kubectl rollout undo deploy/web").out).toBe("deployment.apps/web rolled back");
    run("kubectl rollout status deploy/web");
    expect(run("kubectl get deploy web -o jsonpath='{..image}'").out).toBe("nginx:1.25");
    expect(run("kubectl rollout history deploy/web").out).toContain("2         first\n3         first");
    expect(run("kubectl rollout undo deploy/web --to-revision=9").err).toBe("error: unable to find specified revision 9 in history");
  });

  it("pauses, resumes and restarts", () => {
    web();
    const before = pod("web");
    expect(run("kubectl rollout pause deploy/web").out).toBe("deployment.apps/web paused");
    expect(run("kubectl rollout pause deploy/web").err).toBe('error: deployments.apps "web" is already paused');
    run("kubectl set env deploy/web A=1");
    sh.pass(10);
    expect(pod("web")).toBe(before);
    run("kubectl rollout resume deploy/web");
    sh.pass(20);
    expect(pod("web")).not.toBe(before);
    expect(run("kubectl exec deploy/web -- printenv A").out).toBe("1");
    expect(run("kubectl rollout restart deploy web").out).toBe("deployment.apps/web restarted");
    expect(run("kubectl rollout status svc/web").err).toBe('error: no status viewer has been implemented for "Service"');
  });

  it("scales, and refuses what makes no sense", () => {
    web();
    expect(run("kubectl scale deploy/web --replicas=5").out).toBe("deployment.apps/web scaled");
    sh.pass(5);
    expect(run("kubectl get pods --no-headers | wc -l").out).toBe("5");
    expect(run("kubectl scale deploy/web").err).toContain("The --replicas=COUNT flag is required");
    expect(run("kubectl scale deploy/web --replicas=1 --current-replicas=2").err).toBe("error: Expected replicas to be 2, was 5");
    expect(run("kubectl set image deploy/web x=nginx").err).toBe('error: unable to find container named "x"');
  });
});

describe("kubectl edit, patch and label", () => {
  it("edits with the editor, and opens it again when the change is not good", () => {
    web();
    const vim = (...text: string[]) => [...text.join("")].map((k) => (k === "\n" ? "\r" : k));
    expect(run("kubectl edit deploy web", { keys: vim(":%s/replicas: 3/replicas: 2/\n:wq\n") }).out).toBe("deployment.apps/web edited");
    expect(run("kubectl get deploy web -o jsonpath='{.spec.replicas}'").out).toBe("2");
    expect(run("kubectl edit deploy web", { keys: vim(":q\n") }).info).toBe("Edit cancelled, no changes made.");
    const bad = run("kubectl edit deploy web", { keys: vim(":%s/replicas: 2/replicas: -1/\n:wq\n", ":q\n") });
    expect(bad).toMatchObject({ code: 1, err: "error: Edit cancelled, no valid changes were saved." });
    expect(run("ls /tmp").out).toBe("");
  });

  it("patches in three ways", () => {
    web();
    expect(run(`kubectl patch deploy web -p '{"spec":{"template":{"spec":{"containers":[{"name":"nginx","image":"nginx:1.24"}]}}}}'`).out).toBe("deployment.apps/web patched");
    expect(run("kubectl get deploy web -o jsonpath='{.spec.template.spec.containers[0].ports[0].containerPort} {..image}'").out).toBe("80 nginx:1.24");
    run(`kubectl patch deploy web --type=json -p '[{"op":"replace","path":"/spec/replicas","value":1}]'`);
    run("kubectl patch deploy web --type=merge -p 'metadata: { labels: { x: y } }'");
    expect(run("kubectl get deploy web -o jsonpath='{.spec.replicas} {.metadata.labels.x}'").out).toBe("1 y");
    expect(run("kubectl patch deploy web -p '{}'").out).toBe("deployment.apps/web patched (no change)");
  });

  it("labels, and a pod without the label is not of the deployment any more", () => {
    web();
    const name = pod("web");
    expect(run(`kubectl label pod ${name} app=mine`).err).toBe("error: 'app' already has a value (web), and --overwrite is false");
    expect(run(`kubectl label pod ${name} app=mine --overwrite`).out).toBe(`pod/${name} labeled`);
    sh.pass(5);
    expect(run("kubectl get pods --no-headers | wc -l").out).toBe("4");
    expect(run(`kubectl label pod ${name} app-`).out).toBe(`pod/${name} unlabeled`);
    expect(run(`kubectl label pod ${name}`).err).toBe("error: at least one label update is required");
  });
});

describe("kubectl describe and events", () => {
  it("describes a pod as the real one does", () => {
    run("kubectl run a --image=nginx:1.25");
    sh.pass(5);
    const { out } = run("kubectl describe pod a");
    expect(out).toContain("Name:             a\nNamespace:        default\nPriority:         0\nService Account:  default\nNode:             kind-control-plane/172.18.0.2\n");
    expect(out).toContain("    State:          Running\n      Started:      Sun, 01 Mar 2026 10:00:0");
    expect(out).toMatch(/Events:\n {2}Type {4}Reason {5}Age {3}From {15}Message\n {2}---- {4}------ {5}---- {2}---- {15}-------\n {2}Normal {2}Scheduled {2}5s {4}default-scheduler {2}Successfully assigned default\/a to kind-control-plane/);
  });

  it("describes every kind there is", () => {
    web();
    run("kubectl create cm c --from-literal=a=1; kubectl create secret generic s --from-literal=a=1");
    for (const [what, text] of [["deploy web", "NewReplicaSet:   web-"], ["rs", "Controlled By:  Deployment/web"], ["svc web", "TargetPort:"], ["node", "Allocated resources:"], ["cm c", "a:\n----\n1"], ["secret s", "a:  1 bytes"], ["ns default", "No resource quota."], ["ds -n kube-system", "Pods Status:"], ["ep web", "Addresses:"], ["sc", "IsDefaultClass:"], ["sa default", "Mountable secrets:"]]) {
      const { out, err } = run(`kubectl describe ${what}`);
      expect(err).toBe("");
      expect(out).toContain(text);
      expect(out).not.toMatch(/undefined|NaN|\[object/);
    }
  });

  it("lists events", () => {
    run("kubectl run a --image=nginxx");
    sh.pass(5);
    expect(run("kubectl events --for pod/a --types=Warning").out).toContain("Failed to pull image \"nginxx\"");
    expect(run("kubectl get events --field-selector reason=BackOff --no-headers").out).toMatch(/^\ds +Normal +BackOff +pod\/a +Back-off pulling image "nginxx"$/);
  });
});

describe("the rest of kubectl", () => {
  it("measures the pods, some time after they start", () => {
    run("kubectl run a --image=polinux/stress --limits=cpu=1 -- stress --cpu 2 --vm 1 --vm-bytes 100M");
    run(`kubectl run a --image=polinux/stress --overrides='{"spec":{"containers":[{"name":"a","image":"polinux/stress","args":["stress","--cpu","2","--vm","1","--vm-bytes","100M"],"resources":{"limits":{"cpu":"500m"}}}]}}'`);
    sh.pass(5);
    expect(run("kubectl top pods").err).toBe("error: metrics not available yet");
    sh.pass(20);
    expect(run("kubectl top pod a --no-headers").out).toMatch(/^a +500m +10\dMi$/);
    expect(run("kubectl top node").out).toMatch(/^NAME +CPU\(cores\) +CPU% +MEMORY\(bytes\) +MEMORY%\nkind-control-plane/);
  });

  it("waits for a condition", () => {
    run("kubectl run a --image=nginx:1.25");
    expect(run("kubectl wait --for=condition=Ready pod/a --timeout=20s").out).toBe("pod/a condition met");
    expect(run("kubectl wait --for=jsonpath='{.status.phase}'=Failed pod/a --timeout=2s")).toMatchObject({ code: 1, err: "error: timed out waiting for the condition on pods/a" });
    expect(run("kubectl delete pod a --wait=false; kubectl wait --for=delete pod/a").out).toBe('pod "a" deleted\npod/a condition met');
  });

  it("moves between namespaces with the context", () => {
    run("kubectl create ns dev; kubectl config set-context --current --namespace=dev; kubectl create cm here");
    expect(run("kubectl get cm -o name").out).toBe("configmap/here\nconfigmap/kube-root-ca.crt");
    expect(run("kubectl config view --minify -o jsonpath='{..namespace}'").out).toBe("dev");
    expect(run("kubectl config current-context").out).toBe("kind-kind");
    expect(run("kubectl config use-context x").err).toBe('error: no context exists with the name: "x"');
    expect(run("kubectl get cm -n default -o name").out).toBe("configmap/kube-root-ca.crt");
  });

  it("reads Go templates, and says when one is wrong", () => {
    web();
    expect(run(`kubectl get deploy -o go-template='{{range .items}}{{.metadata.name}} {{.spec.replicas}}{{"\\n"}}{{end}}'`).out.trim()).toMatch(/^web \d$/);
    const bad = run("kubectl get deploy -o go-template='{{range .items}}'");
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("error: error executing template");
  });

  it("does not create an object that was saved from the cluster with its version", () => {
    web();
    run("kubectl get svc web -o yaml > saved.yaml; kubectl delete svc web");
    expect(run("kubectl create -f saved.yaml").err).toContain('error when creating "saved.yaml": resourceVersion should not be set on objects to be created');
    expect(run("sed -i '/resourceVersion/d' saved.yaml; kubectl create -f saved.yaml").out).toBe("service/web created");
  });

  it("says when a field does nothing here", () => {
    run("kubectl create deployment w --image=nginx --dry-run=client -o yaml | sed 's/^      - image: nginx/&\\n        lifecycle: {preStop: {exec: {command: [ls]}}}/' > d.yaml");
    const { out, note } = run("kubectl apply -f d.yaml");
    expect(out).toBe("deployment.apps/w created");
    expect(note).toBe("(this playground keeps lifecycle, but does nothing with it)");
    expect(run("kubectl scale deploy w --replicas=2").note).toBe("");
  });

  it("explains fields", () => {
    expect(run("kubectl explain pod.spec.restartPolicy").out).toContain("FIELD: restartPolicy <string>\nENUM:\n    Always\n    Never\n    OnFailure");
    expect(run("kubectl explain deploy.spec.template.spec.containers.livenessProbe.httpGet --recursive").out).toContain("  port\t<IntOrString> -required-");
    expect(run("kubectl explain pod.spec.x").err).toBe('error: field "x" does not exist');
  });

  it("keeps pods away from a node that is cordoned", () => {
    expect(run("kubectl cordon kind-control-plane").out).toBe("node/kind-control-plane cordoned");
    run("kubectl run a --image=nginx:1.25");
    expect(run("kubectl describe pod a | tail -1").out).toContain("0/1 nodes are available: 1 node(s) were unschedulable. preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling.");
    run("kubectl uncordon kind-control-plane");
    sh.pass(5);
    expect(run("kubectl get pod a -o jsonpath='{.status.phase}'").out).toBe("Running");
  });

  it("has help for every command, with its examples", () => {
    for (const c of ["get", "create", "create deployment", "rollout", "rollout status", "logs", "config set-context", "set image"]) {
      const { out, code } = run(`kubectl ${c} --help`);
      expect(code).toBe(0);
      expect(out).toContain("Usage:\n  kubectl ");
    }
    expect(run("kubectl help scale").out).toContain("--replicas=''");
  });
});

describe("small tools", () => {
  it("lines columns up as Go does", () => {
    expect(align("Name:\tx\nLabels:\ta=b\n\tc=d\nPlain\nA:\tlonger\tz\nBcd:\tq\ty")).toBe("Name:    x\nLabels:  a=b\n         c=d\nPlain\nA:    longer  z\nBcd:  q       y");
  });

  it("reads JSONPath", () => {
    const o = { items: [{ a: 1, n: { "x.y/z": "dot" }, l: ["p", "q"] }, { a: 2, n: {} }] };
    const at = (t: string) => jsonpath(t, o);
    expect(at("{.items[*].a}")).toBe("1 2");
    expect(at("{.items[-1].a}")).toBe("2");
    expect(at("{range .items[*]}{.a}:{end}")).toBe("1:2:");
    expect(at('{.items[?(@.a==2)].a}{"\\n"}')).toBe("2\n");
    expect(at("{.items[?(@.a>1)].a}")).toBe("2");
    expect(at("{.items[0].n.x\\.y/z}{.items[0].n['x.y/z']}")).toBe("dotdot");
    expect(at("{..a}")).toBe("1 2");
    expect(at("{.items[0].l}")).toBe('["p","q"]');
    expect(at("{.items[0].l[0:1]} {.nothing}")).toBe("p ");
    expect(() => at("{.items[")).toThrow();
    expect(() => at("{.items[9]}")).toThrow("array index out of bounds: index 9, length 2");
  });
});
