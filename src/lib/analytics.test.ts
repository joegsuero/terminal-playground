import { describe, it, expect, afterEach, vi } from "vitest";
import { CF_BEACON_SRC, cloudflareBeaconToken } from "./analytics";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("cloudflareBeaconToken", () => {
  it("is undefined when the variable is unset", () => {
    vi.stubEnv("VITE_CF_BEACON_TOKEN", undefined as unknown as string);
    expect(cloudflareBeaconToken()).toBeUndefined();
  });

  it("is undefined for an empty or blank value", () => {
    vi.stubEnv("VITE_CF_BEACON_TOKEN", "");
    expect(cloudflareBeaconToken()).toBeUndefined();
    vi.stubEnv("VITE_CF_BEACON_TOKEN", "   ");
    expect(cloudflareBeaconToken()).toBeUndefined();
  });

  it("returns the token, trimmed", () => {
    vi.stubEnv("VITE_CF_BEACON_TOKEN", "  abc123  ");
    expect(cloudflareBeaconToken()).toBe("abc123");
  });
});

describe("CF_BEACON_SRC", () => {
  it("points at Cloudflare over https", () => {
    expect(CF_BEACON_SRC).toBe(
      "https://static.cloudflareinsights.com/beacon.min.js"
    );
  });
});
