/**
 * CartFlow is local-only. Shared by proxy.ts and by routes excluded from the proxy (large uploads).
 * Extra hosts (e.g. a private Tailscale name) can be allowed via CARTFLOW_ALLOWED_HOSTS=a,b.
 */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isAllowedHost(hostHeader: string | null): boolean {
  const host = (hostHeader ?? "").toLowerCase();
  const hostname = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  if (LOOPBACK.has(hostname)) return true;
  const extra = (process.env.CARTFLOW_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return extra.includes(hostname);
}
