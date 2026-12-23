import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeCluster, loadCluster, serializeCluster } from "@/lib/k8s/system";
import { clusterShell } from "./testShell";

let sh: ReturnType<typeof clusterShell>;
const run = (line: string) => sh.run(line);
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-01T10:00:00Z") });
  sh = clusterShell();
});
afterEach(() => {
  closeCluster(sh.cluster);
  vi.useRealTimers();
});

/** A server with a page of its own, and its service. */
const server = (name: string, text: string) => {
  run(`kubectl create configmap ${name} --from-literal=index.html=${text}`);
  sh.write(`${name}.yaml`, `{apiVersion: v1, kind: Pod, metadata: {name: ${name}, labels: {run: ${name}}}, spec: {containers: [{name: web, image: nginx, volumeMounts: [{name: page, mountPath: /usr/share/nginx/html}]}], volumes: [{name: page, configMap: {name: ${name}}}]}}`);
  run(`kubectl apply -f ${name}.yaml && kubectl expose pod ${name} --port=80`);
};

it("answers at localhost with nothing until there is an Ingress", () => {
  expect(run("curl -s localhost").out).toContain("404 Not Found");
  expect(run("curl localhost:30080").err).toBe("curl: (56) Recv failure: Connection reset by peer");
  run("kubectl scale deployment -n ingress-nginx ingress-nginx-controller --replicas=0");
  sh.pass(3);
  expect(run("curl localhost").err).toBe("curl: (56) Recv failure: Connection reset by peer");
});

it("sends each host and path to its service", () => {
  server("one", "first");
  server("two", "second");
  expect(run("kubectl create ingress sites --class=nginx --rule='one.localhost/*=one:80' --rule='*.shop.local/*=two:80' --rule='one.localhost/index.html=two:80'").out).toBe("ingress.networking.k8s.io/sites created");
  expect(run("kubectl get ingress sites --no-headers").out).toMatch(/^sites +nginx +one\.localhost,\*\.shop\.local +80 +0s$/);
  sh.pass(6);
  expect(run("kubectl get ingress sites -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'").out).toBe("localhost");
  expect(run("curl -s one.localhost").out).toBe("first");
  expect(run("curl -s one.localhost/index.html").out).toBe("second");
  expect(run("curl -s -H 'Host: eu.shop.local' localhost").out).toBe("second");
  expect(run("curl -s -o /dev/null -w '%{http_code}' -H 'Host: other.org' localhost").out).toBe("404");
  run("echo '127.0.0.1 a.shop.local' | sudo tee -a /etc/hosts");
  expect(run("curl -s a.shop.local; wget -qO- a.shop.local").out).toBe("secondsecond");
  run("kubectl delete pod one --now");
  expect(run("curl -s one.localhost").out).toContain("503 Service Temporarily Unavailable");
  expect(run("kubectl logs -n ingress-nginx deploy/ingress-nginx-controller --tail=1").out).toMatch(/"GET \/ HTTP\/1.1" 503 .*\[default-one-80\]/);
});

it("rewrites paths, sends to https, and needs the class and a place of its own", () => {
  server("one", "first");
  sh.pass(4);
  run("kubectl create ingress api --class=nginx --rule='x.localhost/api*=one:80' --annotation=nginx.ingress.kubernetes.io/rewrite-target=/");
  expect(run("curl -s x.localhost/api").out).toBe("first");
  expect(run("kubectl create ingress again --class=nginx --rule='x.localhost/api*=one:80'").err).toBe('Error from server (BadRequest): admission webhook "validate.nginx.ingress.kubernetes.io" denied the request: host "x.localhost" and path "/api" is already defined in ingress default/api');
  run("kubectl create ingress safe --class=nginx --rule='s.localhost/*=one:80,tls=cert'");
  expect(run("curl -sI s.localhost").out).toContain("Location: https://s.localhost/");
  expect(run("curl https://s.localhost").err).toContain("curl: (60) SSL certificate problem: self-signed certificate");
  expect(run("curl -ks https://s.localhost").out).toBe("first");
  expect(run("wget -qO- --no-check-certificate https://s.localhost").out).toBe("first");
  run("kubectl create ingress lost --class=traefik --rule='t.localhost/*=one:80'");
  sh.pass(8);
  expect(run("curl -s t.localhost").out).toContain("404");
  expect(run("kubectl get ingress lost --no-headers").out).toMatch(/^lost +traefik +t\.localhost +80 /);
  expect(run("kubectl create ingress bad --rule=foo").err).toContain("rule foo is invalid and should be in format host/path=svcname:svcport[,tls[=secret]]");
});

it("reaches a NodePort by the node, and 30080 by localhost too", () => {
  server("one", "first");
  sh.pass(4);
  run("kubectl create service nodeport one2 --tcp=80:80 --node-port=30080");
  run(`kubectl patch service one2 -p '{"spec":{"selector":{"app":null,"run":"one"}}}'`);
  expect(run("curl -s localhost:30080; curl -s 172.18.0.2:30080").out).toBe("firstfirst");
});

it("goes on after a reload", () => {
  server("one", "first");
  run("kubectl create ingress a --class=nginx --rule='one.localhost/*=one:80'");
  sh.pass(6);
  const json = serializeCluster(sh.cluster);
  closeCluster(sh.cluster);
  sh = clusterShell(loadCluster(json));
  sh.pass(1);
  expect(run("curl -s one.localhost").out).toBe("first");
});
