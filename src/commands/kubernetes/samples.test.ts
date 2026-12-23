import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeCluster } from "@/lib/k8s/system";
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

it("the servers of the documentation say who they are", () => {
  run("kubectl create deployment hello --image=gcr.io/google-samples/hello-app:1.0 && kubectl expose deployment hello --port=80 --target-port=8080");
  run("kubectl create deployment boot --image=gcr.io/google-samples/kubernetes-bootcamp:v1 && kubectl expose deployment boot --port=80 --target-port=8080");
  run("kubectl create deployment node --image=registry.k8s.io/e2e-test-images/agnhost:2.39 -- /agnhost netexec --http-port=8080 && kubectl expose deployment node --port=80 --target-port=8080");
  run("kubectl run echo --image=hashicorp/http-echo --port=5678 --expose -- -text=hi && kubectl run php --image=registry.k8s.io/hpa-example --port=80 --expose");
  run("kubectl run me --image=curlimages/curl --command -- sleep 1000 && kubectl run silent --image=hashicorp/http-echo");
  sh.pass(8);
  const ask = (url: string) => run(`kubectl exec me -- curl -s ${url}`).out;
  expect(ask("hello")).toMatch(/^Hello, world!\nVersion: 1\.0\.0\nHostname: hello-/);
  expect(ask("boot")).toMatch(/^Hello Kubernetes bootcamp! \| Running on: boot-\S+ \| v=1$/);
  expect(ask("node/hostname")).toMatch(/^node-/);
  expect(ask("'node/echo?msg=yes'")).toBe("yes");
  expect(ask("echo:5678")).toBe("hi");
  expect(ask("php")).toBe("OK!");
  expect(run("kubectl logs silent").out).toBe("Missing -text option!");
  run("kubectl set image deployment/hello hello-app=gcr.io/google-samples/hello-app:2.0 && kubectl rollout status deployment/hello");
  expect(ask("hello")).toContain("Version: 2.0.0");
  expect(run("kubectl exec deploy/hello -- sh").err).toContain("executable file not found");
});
