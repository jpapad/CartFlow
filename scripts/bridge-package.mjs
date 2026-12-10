// Builds dist/cartflow-bridge.ocmod.zip for OpenCart 3.0.3.6 Extensions > Installer.
//
//   npm run bridge:package -- --shop https://your-shop.gr [--allow-create] [--allow-price-update] [--allow-activate] [--allow-stock] [--allow-ip 1.2.3.4] [--no-https]
//
// --allow-create enables the INSERT-only create-product action (Phase 4). Without it the
// bridge stays strictly read-only.
// --allow-price-update enables update-price: changes ONLY the price column of one existing
// product, only if the current price still equals the one the user confirmed.
// --allow-activate enables set-status: enables/disables ONE product (status column only), only
// if its status is still the expected one. CartFlow uses it only for products it created itself.
// --allow-stock enables set-quantity: sets the quantity of ONE product (quantity column only), only
// if it still equals the expected value. CartFlow uses it only for products it created itself.
//
// - Generates a NEW random token, writes it (and the bridge URL) into .env.local.
// - Bakes ONLY the SHA-256 hash of the token into the PHP file inside the zip.
// - Zip contains exactly one file: upload/catalog/controller/extension/cartflow_bridge/api.php
//   (no install.xml => no OCMOD modification, no existing OpenCart file is touched).
import { randomBytes, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const allowIps = args.flatMap((a, i) => (a === "--allow-ip" ? [args[i + 1]] : []));
const requireHttps = !args.includes("--no-https");
const allowCreate = args.includes("--allow-create");
const allowPrice = args.includes("--allow-price-update");
const allowActivate = args.includes("--allow-activate");
const allowStock = args.includes("--allow-stock");
const shop = opt("--shop");

for (const ip of allowIps) {
  if (!/^[0-9a-fA-F:.]+$/.test(ip ?? "")) throw new Error(`Invalid --allow-ip value: ${ip}`);
}
let bridgeUrl;
if (shop) {
  const u = new URL(shop);
  if (u.protocol !== "https:" && requireHttps) throw new Error("--shop must be https:// (or pass --no-https for a local test shop)");
  u.pathname = u.pathname.replace(/\/?(index\.php)?$/, "/index.php");
  u.search = "?route=extension/cartflow_bridge/api";
  bridgeUrl = u.toString();
}

// 1) token + hash
const token = randomBytes(32).toString("base64url");
const hash = createHash("sha256").update(token).digest("hex");

// 2) render PHP
const template = readFileSync(path.join(root, "opencart-bridge/template/api.php"), "utf8");
const php = template
  .replace("'__TOKEN_SHA256__'", `'${hash}'`)
  .replace("__REQUIRE_HTTPS__", requireHttps ? "true" : "false")
  .replace("__ALLOW_CREATE__", allowCreate ? "true" : "false")
  .replace("__ALLOW_PRICE_UPDATE__", allowPrice ? "true" : "false")
  .replace("__ALLOW_ACTIVATE__", allowActivate ? "true" : "false")
  .replace("__ALLOW_STOCK__", allowStock ? "true" : "false")
  .replace("__ALLOWED_IPS__", allowIps.map((ip) => `'${ip}'`).join(", "));
if (/__[A-Z_]+__/.test(php.replace(/__(construct|get|set)\b/g, ""))) throw new Error("Unreplaced placeholder in template");

// 3) zip
const work = mkdtempSync(path.join(tmpdir(), "cartflow-bridge-"));
const dir = path.join(work, "upload/catalog/controller/extension/cartflow_bridge");
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, "api.php"), php);
mkdirSync(path.join(root, "dist"), { recursive: true });
const out = path.join(root, "dist/cartflow-bridge.ocmod.zip");
rmSync(out, { force: true });
execFileSync("zip", ["-r", "-X", "-q", out, "upload"], { cwd: work });
rmSync(work, { recursive: true, force: true });

// 4) .env.local (update only our keys, keep everything else)
const envPath = path.join(root, ".env.local");
let env = existsSync(envPath) ? readFileSync(envPath, "utf8") : readFileSync(path.join(root, ".env.example"), "utf8");
const setKey = (k, v) => {
  const line = `${k}=${v}`;
  env = new RegExp(`^${k}=.*$`, "m").test(env) ? env.replace(new RegExp(`^${k}=.*$`, "m"), line) : env.trimEnd() + `\n${line}\n`;
};
setKey("OPENCART_BRIDGE_TOKEN", token);
if (bridgeUrl) setKey("OPENCART_BRIDGE_URL", bridgeUrl);
if (!requireHttps) setKey("OPENCART_BRIDGE_ALLOW_HTTP", "true");
writeFileSync(envPath, env, { mode: 0o600 });

console.log(`
✔ Built   ${path.relative(root, out)}
✔ Updated .env.local  (OPENCART_BRIDGE_TOKEN${bridgeUrl ? ", OPENCART_BRIDGE_URL" : ""})
  Mode: ${allowCreate ? "read + create NEW products (INSERT-only, status=0)" : "read-only"}${allowPrice ? " + price changes (price column only, confirmed)" : ""}${allowActivate ? " + activate products created by CartFlow (status column only, confirmed)" : ""}${allowStock ? " + set quantity of products created by CartFlow (quantity column only, confirmed)" : ""}
  HTTPS required: ${requireHttps} · IP allow-list: ${allowIps.length ? allowIps.join(", ") : "(none)"}
${bridgeUrl ? `  Bridge URL: ${bridgeUrl}` : "  ⚠ No --shop given: set OPENCART_BRIDGE_URL in .env.local to https://<shop>/index.php?route=extension/cartflow_bridge/api"}

Each run creates a NEW token: re-upload the new zip, otherwise you'll get 401.
`);
