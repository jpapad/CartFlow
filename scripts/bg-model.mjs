// Downloads the built-in background-removal model (ISNet general use, Apache-2.0, ~170 MB)
// to <CARTFLOW_DATA_DIR>/models/isnet-general-use.onnx and verifies its SHA-256.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const URL_ = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx";
const SHA256 = "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a";
const dir = path.resolve(process.env.CARTFLOW_DATA_DIR?.trim() || "./data", "models");
const file = path.join(dir, "isnet-general-use.onnx");
const sha = (b) => createHash("sha256").update(b).digest("hex");

if (existsSync(file) && sha(readFileSync(file)) === SHA256) {
  console.log(`Υπάρχει ήδη και είναι σωστό: ${file}`);
  process.exit(0);
}
mkdirSync(dir, { recursive: true });
console.log(`Λήψη ${URL_} …`);
const res = await fetch(URL_);
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const buf = Buffer.from(await res.arrayBuffer());
if (sha(buf) !== SHA256) throw new Error("Λάθος checksum — το αρχείο δεν αποθηκεύτηκε.");
writeFileSync(file + ".part", buf);
renameSync(file + ".part", file);
console.log(`OK: ${file} (${(buf.length / 1e6).toFixed(0)} MB)`);
