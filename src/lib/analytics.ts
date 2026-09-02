/**
 * Analytics configuration.
 *
 * The site uses Cloudflare Web Analytics: cookie-free, no consent banner
 * needed, and it works on GitHub Pages because the beacon is plain JS and does
 * not require the site to be proxied through Cloudflare.
 *
 * Scope, stated plainly: the beacon reports page views, referrers, countries,
 * devices and Core Web Vitals. It does NOT support custom events, so the
 * learning funnel (first command run, lesson started, lesson completed) is not
 * measured here. Adding that means swapping in a provider that supports events
 * -- Umami or Plausible -- which is a change to this file plus the component
 * that reads it.
 */

export const CF_BEACON_SRC = "https://static.cloudflareinsights.com/beacon.min.js";

/**
 * The beacon token, or undefined when analytics should stay off.
 *
 * Set VITE_CF_BEACON_TOKEN in `.env.local` (or in the shell before a build) to
 * the token Cloudflare shows after adding the site under Web Analytics. With
 * no token the beacon is never injected, which is what we want in dev and in
 * anyone's fork.
 */
export const cloudflareBeaconToken = (): string | undefined => {
  const token = import.meta.env.VITE_CF_BEACON_TOKEN;
  return typeof token === "string" && token.trim() !== "" ? token.trim() : undefined;
};
