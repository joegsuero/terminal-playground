import { useEffect } from "react";
import { CF_BEACON_SRC, cloudflareBeaconToken } from "@/lib/analytics";

/**
 * Injects the Cloudflare Web Analytics beacon, once, when a token is
 * configured. Renders nothing.
 *
 * Injected from here rather than hardcoded in index.html so the token stays a
 * build-time variable and so dev, tests and forks run with no analytics at all
 * unless someone opts in.
 */
export const CloudflareAnalytics = () => {
  useEffect(() => {
    const token = cloudflareBeaconToken();
    if (!token) return;
    if (document.querySelector(`script[src="${CF_BEACON_SRC}"]`)) return;

    const script = document.createElement("script");
    script.src = CF_BEACON_SRC;
    script.defer = true;
    script.dataset.cfBeacon = JSON.stringify({ token });
    document.head.appendChild(script);
  }, []);

  return null;
};
