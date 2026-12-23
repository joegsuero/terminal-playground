import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { closeCluster, newCluster } from "@/lib/k8s/system";
import { KubernetesSession } from "@/lib/KubernetesSession";
import { commandMatches } from "@/lib/lessonCheck";
import { ReadlineShell } from "@/lib/ReadlineShell";
import { kubernetesLessons } from "./kubernetesLessons";

// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
/** Longest a step may take, in seconds, and what a person takes to read one and type the next. */
const PATIENCE = 8;
const READING = 1;

const screens = new Map<string, string>();
let session: KubernetesSession;
let press: (data: string) => void = () => {};
let screen = "";
const runs: { line: string; ok: boolean }[] = [];

beforeAll(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-01T10:00:20Z") });
  session = new KubernetesSession(newCluster());
  const terminal = {
    write: (text: string) => void (screen += text),
    focus() {},
    onData: (fn: (data: string) => void) => ((press = fn), { dispose() {} }),
  };
  new ReadlineShell(terminal as unknown as Terminal, session, { onExit() {}, onUpdate() {}, onCommand: (line, ok) => runs.push({ line, ok }) }).start(false);
});
afterAll(() => {
  closeCluster(session.cluster);
  vi.useRealTimers();
});

/** Type a line key by key, and let the time pass until there is a prompt again. Returns the seconds it took and what it printed. */
const type = (command: string) => {
  runs.length = 0;
  screen = "";
  for (const key of command) press(key);
  const line = screen.length;
  press("\r");
  let took = 0;
  for (; !/[$#] $/.test(plain(screen.slice(line))) && took < PATIENCE; took += 0.1) vi.advanceTimersByTime(100);
  return { took, shown: plain(screen.slice(line)) };
};

describe("the Kubernetes lessons", () => {
  it.each(kubernetesLessons)("lesson $id, $title: every step can be typed, in order", ({ id, commands, commandExplanations, expectedOutputs }) => {
    expect(commandExplanations).toHaveLength(commands.length);
    expect(expectedOutputs).toHaveLength(commands.length);
    commands.forEach((command, i) => {
      const { took, shown } = type(command);
      const at = `step ${i + 1}: ${command}\n${shown.slice(-900)}`;
      expect(took, at).toBeLessThan(6);
      expect(runs, at).toHaveLength(1);
      expect(commandMatches(runs[0].line, command), at).toBe(true);
      // One that takes its time is reported when it starts, before anyone knows how it ends.
      if (took === 0) expect(runs[0].ok, at).toBe(!/\bfails\b/.test(commandExplanations[i]));
      screen = "";
      vi.advanceTimersByTime(READING * 1000);
      // What runs in the background may have said something in the meantime.
      screens.set(`${id}.${i + 1}`, shown + plain(screen));
    });
  });

  it("say what each step prints", () => {
    /** What the learner is told to look for. */
    const promised: [step: string, ...texts: (string | RegExp)[]][] = [
      ["1.1", "Client Version: v1.31.0", "Server Version: v1.31.0"],
      ["1.3", /kind-control-plane +Ready/],
      ["1.6", "KIND:       Pod"],
      ["2.4", /hello +1\/1 +Running .*10\.244\.0\.\d+/],
      ["2.5", "Successfully assigned default/hello", "Started container hello"],
      ["2.7", "root@hello:/#"],
      ["2.8", "50x.html  index.html"],
      ["2.11", "No resources found in default namespace."],
      ["3.3", /web +3\/3/],
      ["3.7", /(web-\S+ +\S+ +(Running|ContainerCreating)[^]*){3}/],
      ["3.10", "deployment.apps/web   2/2"],
      ["4.3", /10\.244\.0\.\d+:80,10\.244\.0\.\d+:80/],
      ["4.6", "<title>Welcome to nginx!</title>"],
      ["4.7", "Name:\tweb.default.svc.cluster.local"],
      ["4.8", "Forwarding from 127.0.0.1:8080 -> 80"],
      ["4.9", "<!DOCTYPE html>", "Handling connection for 8080"],
      ["5.5", /^client .*Running/m],
      ["5.7", /Selector: +app=web/],
      ["5.9", /web +<none>/],
      ["5.11", /10\.244\.0\.\d+:80,/],
      ["6.5", "-  replicas: 3\n+  replicas: 4"],
      ["6.6", "deployment.apps/web configured"],
      ["6.7", "deployment.apps/web unchanged"],
      ["7.3", "new replicas have been updated", "successfully rolled out"],
      ["7.4", /web-\S+ +4 +4 +4 /, /web-\S+ +0 +0 +0 /],
      ["7.6", "2         nginx 1.26"],
      ["7.9", "nginx:1.25"],
      ["8.2", "error: timed out waiting for the condition"],
      ["8.3", /(ErrImagePull|ImagePullBackOff)[^]*(ErrImagePull|ImagePullBackOff)/, /(Running[^]*){3}/],
      ["8.4", "nginx:1.999: not found"],
      ["8.5", /web +3\/4/],
      ["9.3", /(Error|CrashLoopBackOff) +[1-9]/],
      ["9.4", "starting\ncat: can't open '/config/app.conf': No such file or directory"],
      ["9.5", "starting\ncat: can't open"],
      ["9.6", /Exit Code: +1/],
      ["10.4", "PASSWORD:  6 bytes"],
      ["10.5", "s3cret"],
      ["10.9", "COLOR=blue\nDB_PASSWORD=s3cret"],
      ["10.13", "Hello, world\nThis file comes from a ConfigMap."],
      ["11.4", /health +0\/1 +Running +0/],
      ["11.5", "Readiness probe failed: HTTP probe failed with statuscode: 404"],
      ["11.10", /health +0\/1 +Running +1 /],
      ["11.11", "Container nginx failed liveness probe, will be restarted"],
      ["12.1", "kind-control-plane"],
      ["12.3", /cpu +\d+m \(\d+%\)/],
      ["12.5", "Pending"],
      ["12.6", "0/1 nodes are available: 1 Insufficient cpu"],
      ["12.10", /web +Deployment\/web .* 2 +5 /],
      ["13.3", "3\n2\n1\nliftoff"],
      ["13.4", /countdown +Complete +1\/1/],
      ["13.8", "2026"],
      ["14.5", "db-0", "db-1"],
      ["14.6", /data-db-0 +Bound[^]*data-db-1 +Bound/],
      ["14.11", "blue"],
      ["14.12", "PONG"],
      ["15.4", /^default +web [^]*^dev +web /m],
      ["15.8", "exceeded quota: small"],
      ["15.9", /pods +2 +2/],
      ["16.2", "404 Not Found"],
      ["16.5", "<title>Welcome to nginx!</title>"],
      ["16.10", "Hello, world!", "Hostname: hello-"],
      ["16.12", "[default-web-80]", "[default-hello-80]"],
      ["17.6", "data-db-0", "data-db-1"],
      ["17.10", "service/kubernetes"],
    ];
    for (const [step, ...texts] of promised) for (const text of texts) {
      if (typeof text === "string") expect(screens.get(step), step).toContain(text);
      else expect(screens.get(step), step).toMatch(text);
    }
    // The last one: nothing of the lessons is left.
    expect(screens.get("17.10")).not.toMatch(/pod\/|deployment|web|db/);
  });
});
