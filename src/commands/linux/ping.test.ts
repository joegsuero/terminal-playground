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

  it("without -c says it stopped where a real ping would keep going", () => {
    const lines = run("localhost");
    expect(replies(lines[0].content)).toBe(4);
    expect(lines[1].content).toMatch(/real ping keeps going until you press Ctrl\+C/);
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
