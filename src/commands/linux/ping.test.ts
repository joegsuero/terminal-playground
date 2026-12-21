import { describe, expect, it } from "vitest";
import { ping } from "./ping";

const run = (...args: string[]) => ping.execute(args, null);
const text = (...args: string[]) => run(...args).map((l) => l.content).join("\n");
const replies = (out: string) => out.split("\n").filter((l) => l.startsWith("64 bytes")).length;

/** Issue #5: "ping localhost" promised continuous output and stopped at 3. */
describe("ping", () => {
  it("sends exactly -c replies and prints the statistics", () => {
    const out = text("-c", "4", "localhost");
    expect(out).toMatch(/^PING localhost \(127\.0\.0\.1\) 56\(84\) bytes of data\./);
    expect(replies(out)).toBe(4);
    expect(out).toContain("64 bytes from localhost (127.0.0.1): icmp_seq=4 ttl=64");
    expect(out).toContain("4 packets transmitted, 4 received, 0% packet loss");
    expect(out).toMatch(/rtt min\/avg\/max\/mdev = [\d.]+\/[\d.]+\/[\d.]+\/[\d.]+ ms/);
    expect(out).not.toContain("simulated");
  });

  it("accepts the count glued to the flag", () => {
    expect(replies(text("-c2", "localhost"))).toBe(2);
  });

  it("in a pipe, without -c, stops after 4 and says why", () => {
    const lines = run("localhost");
    expect(replies(lines[0].content)).toBe(4);
    expect(lines[1].content).toMatch(/cannot wait for Ctrl\+C/);
    expect(lines[1].segments?.[0].color).toBe("note");
  });

  it("does not take a flag for the host (the old bug)", () => {
    const out = text("-c", "3", "google.com");
    expect(out).toMatch(/^PING google\.com \(142\.250\.184\.14\)/);
    expect(out).not.toContain("PING -c");
    expect(replies(out)).toBe(3);
  });

  it("resolves an unknown domain the same way every time, not to 127.0.0.1", () => {
    const a = text("-c", "1", "my-site.dev");
    expect(a).not.toContain("127.0.0.1");
    expect(text("-c", "1", "my-site.dev")).toBe(a);
  });

  it("pings an IP address as is", () => {
    expect(text("-c", "1", "10.0.0.7")).toContain("64 bytes from 10.0.0.7:");
  });

  it("-q prints only the summary", () => {
    const out = text("-q", "-c", "5", "localhost");
    expect(replies(out)).toBe(0);
    expect(out).toContain("5 packets transmitted");
  });

  it("reports the errors a real ping reports", () => {
    expect(run()[0]).toMatchObject({ type: "error", content: "ping: usage error: Destination address required" });
    expect(run("-c", "0", "localhost")[0]).toMatchObject({ type: "error", content: "ping: invalid argument: '0'" });
    expect(run("nosuchhost")[0]).toMatchObject({ type: "error", content: "ping: nosuchhost: Name or service not known" });
    expect(run("-z", "localhost")[0].type).toBe("error");
  });
});

describe("ping, live", () => {
  const live = (...args: string[]) => ping.follow!(args, null)!;

  it("prints the header first, then one reply per tick a second apart", () => {
    const { lines, stream } = live("localhost");
    expect(lines[0].content).toBe("PING localhost (127.0.0.1) 56(84) bytes of data.");
    const first = stream!.tick();
    expect(first.lines[0].content).toMatch(/icmp_seq=1 ttl=64/);
    expect(first.next).toBe(1000);
    expect(stream!.tick().lines[0].content).toMatch(/icmp_seq=2/);
  });

  it("keeps going without -c, and Ctrl+C prints the statistics so far", () => {
    const { stream } = live("google.com");
    for (let i = 0; i < 7; i++) expect(stream!.tick().next).toBe(1000);
    const stats = stream!.interrupt().map((l) => l.content).join("\n");
    expect(stats).toContain("--- google.com ping statistics ---");
    expect(stats).toContain("7 packets transmitted, 7 received");
  });

  it("with -c ends by itself after the last reply, statistics included", () => {
    const { stream } = live("-c", "2", "localhost");
    stream!.tick();
    const last = stream!.tick();
    expect(last.next).toBeNull();
    expect(last.lines.map((l) => l.content).join("\n")).toMatch(/icmp_seq=2[\s\S]*2 packets transmitted/);
  });

  it("-i sets the interval, never below 0.2s", () => {
    expect(live("-i", "0.5", "localhost").stream!.tick().next).toBe(500);
    expect(live("-i", "0", "localhost").stream!.tick().next).toBe(200);
  });

  it("-q prints nothing per reply", () => {
    expect(live("-q", "localhost").stream!.tick().lines).toEqual([]);
  });

  it("Ctrl+C before the first reply prints no rtt line", () => {
    const stats = live("localhost").stream!.interrupt()[0].content;
    expect(stats).toContain("0 packets transmitted");
    expect(stats).not.toContain("rtt");
  });

  it("bad arguments fall back to the one-shot errors", () => {
    expect(ping.follow!(["-c", "0", "localhost"], null)).toBeNull();
    expect(ping.follow!([], null)).toBeNull();
  });
});
