import "server-only";

export type BridgeConfig = {
  url: URL;
  token: string;
  timeoutMs: number;
};

export type BridgeConfigStatus =
  | { configured: true; host: string; maskedPath: string; protocol: string; tokenLength: number }
  | { configured: false; problems: string[] };

function readBridgeEnv(): { config?: BridgeConfig; problems: string[] } {
  const problems: string[] = [];
  const rawUrl = process.env.OPENCART_BRIDGE_URL?.trim() ?? "";
  const token = process.env.OPENCART_BRIDGE_TOKEN?.trim() ?? "";
  const allowHttp = process.env.OPENCART_BRIDGE_ALLOW_HTTP === "true";
  const timeoutMs = Number(process.env.OPENCART_BRIDGE_TIMEOUT_MS ?? 20000) || 20000;

  let url: URL | undefined;
  if (!rawUrl) {
    problems.push("Λείπει το OPENCART_BRIDGE_URL.");
  } else {
    try {
      url = new URL(rawUrl);
      if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) {
        problems.push("Το OPENCART_BRIDGE_URL πρέπει να είναι https:// (ή όρισε OPENCART_BRIDGE_ALLOW_HTTP=true μόνο για τοπικό test).");
      }
      if (url.username || url.password) problems.push("Το URL δεν πρέπει να περιέχει credentials.");
    } catch {
      problems.push("Το OPENCART_BRIDGE_URL δεν είναι έγκυρο URL.");
    }
  }
  if (!token) problems.push("Λείπει το OPENCART_BRIDGE_TOKEN.");
  else if (token.length < 32) problems.push("Το OPENCART_BRIDGE_TOKEN είναι πολύ μικρό (min 32 χαρακτήρες).");

  if (problems.length || !url) return { problems };
  return { config: { url, token, timeoutMs }, problems };
}

/** Server-only. Throws if not configured. */
export function getBridgeConfig(): BridgeConfig {
  const { config, problems } = readBridgeEnv();
  if (!config) throw new Error(problems.join(" "));
  return config;
}

/** Safe-to-display status (never contains the token or the full secret path). */
export function getBridgeConfigStatus(): BridgeConfigStatus {
  const { config, problems } = readBridgeEnv();
  if (!config) return { configured: false, problems };
  const segments = config.url.pathname.split("/").filter(Boolean);
  const maskedPath =
    "/" + segments.map((s, i) => (i === segments.length - 1 ? s : s.slice(0, 3) + "•••")).join("/");
  return {
    configured: true,
    host: config.url.host,
    protocol: config.url.protocol.replace(":", ""),
    maskedPath,
    tokenLength: config.token.length,
  };
}

/** Storefront base URL derived from the bridge URL (e.g. "https://shop.gr/"), for product links. No secrets. */
export function getShopBase(): string | null {
  const { config } = readBridgeEnv();
  if (!config) return null;
  return config.url.origin + config.url.pathname.replace(/index\.php$/, "").replace(/[^/]*$/, "");
}

export function getDataDir(): string {
  return process.env.CARTFLOW_DATA_DIR?.trim() || "./data";
}
