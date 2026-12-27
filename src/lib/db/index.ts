import "server-only";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { getDataDir } from "@/lib/env";
import { TOBAKI_SEED } from "@/lib/suppliers/seed";

/**
 * Local SQLite storage (Node's built-in node:sqlite — no native build step).
 * Holds: supplier profiles, cached OpenCart reference data and (Phase 2+) drafts/queue.
 */

const MIGRATIONS: string[] = [
  // v1
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE suppliers (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     profile_json TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE oc_reference_cache (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     data_json TEXT NOT NULL,
     fetched_at TEXT NOT NULL
   );`,
  // v2 — Phase 2: PDF scans (one per uploaded catalogue) and their detected items (the queue)
  `CREATE TABLE scans (
     id TEXT PRIMARY KEY,
     supplier_id TEXT NOT NULL,
     file_name TEXT NOT NULL,
     file_sha256 TEXT NOT NULL,
     file_size INTEGER NOT NULL,
     page_count INTEGER NOT NULL,
     code_pattern TEXT NOT NULL DEFAULT '',
     last_checked_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE scan_pages (
     scan_id TEXT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     page INTEGER NOT NULL,
     segments_json TEXT NOT NULL,
     extracted_at TEXT NOT NULL,
     PRIMARY KEY (scan_id, page)
   );
   CREATE TABLE scan_items (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     scan_id TEXT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     code TEXT NOT NULL,
     code_norm TEXT NOT NULL,
     pages_json TEXT NOT NULL DEFAULT '[]',
     title_detected TEXT NOT NULL DEFAULT '',
     title TEXT NOT NULL DEFAULT '',
     price_raw TEXT,
     context TEXT NOT NULL DEFAULT '',
     source TEXT NOT NULL CHECK (source IN ('pdf','manual')),
     oc_status TEXT NOT NULL DEFAULT 'unchecked'
       CHECK (oc_status IN ('unchecked','new','exists','possible_duplicate')),
     oc_matches_json TEXT NOT NULL DEFAULT '[]',
     selected INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (scan_id, code_norm)
   );
   CREATE INDEX scan_items_code_norm ON scan_items(code_norm);`,
  // v3 — Phases 3–4: per-item work (supplier match, AI texts, final fields, send state) and images
  `CREATE TABLE item_work (
     item_id INTEGER PRIMARY KEY REFERENCES scan_items(id) ON DELETE CASCADE,
     search_query TEXT,
     search_url TEXT,
     candidates_json TEXT,
     searched_at TEXT,
     search_error TEXT,
     supplier_url TEXT,
     supplier_title TEXT,
     supplier_text TEXT,
     supplier_images_json TEXT NOT NULL DEFAULT '[]',
     ai_json TEXT,
     ai_model TEXT,
     ai_at TEXT,
     fields_json TEXT NOT NULL DEFAULT '{}',
     ready INTEGER NOT NULL DEFAULT 0,
     send_status TEXT NOT NULL DEFAULT 'none' CHECK (send_status IN ('none','sending','sent','error')),
     oc_product_id INTEGER,
     sent_at TEXT,
     send_error TEXT,
     send_response_json TEXT,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE item_images (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     item_id INTEGER NOT NULL REFERENCES scan_items(id) ON DELETE CASCADE,
     source TEXT NOT NULL CHECK (source IN ('supplier','paste','upload')),
     source_url TEXT,
     original_file TEXT NOT NULL,
     processed_file TEXT,
     options_json TEXT NOT NULL DEFAULT '{}',
     approved INTEGER NOT NULL DEFAULT 0,
     sort INTEGER NOT NULL DEFAULT 0,
     width INTEGER,
     height INTEGER,
     bytes INTEGER,
     created_at TEXT NOT NULL
   );
   CREATE INDEX item_images_item ON item_images(item_id, sort);`,
  // v4 — Tobaki title convention ("... TOBAKI") for profiles created before the field existed
  `UPDATE suppliers SET profile_json = json_set(profile_json, '$.titleSuffix', 'TOBAKI')
     WHERE id = 'tobaki' AND json_extract(profile_json, '$.titleSuffix') IS NULL;`,
  // v5 — per-line decision, price override, and the log of (confirmed) price changes on existing products
  `ALTER TABLE scan_items ADD COLUMN decision TEXT NOT NULL DEFAULT 'none' CHECK (decision IN ('none','ignore','later'));
   ALTER TABLE scan_items ADD COLUMN price_override REAL;
   CREATE TABLE price_changes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     item_id INTEGER REFERENCES scan_items(id) ON DELETE SET NULL,
     scan_id TEXT,
     product_id INTEGER NOT NULL,
     model TEXT NOT NULL,
     name TEXT,
     old_price REAL NOT NULL,
     new_price REAL NOT NULL,
     vat_pct REAL NOT NULL DEFAULT 0,
     status TEXT NOT NULL CHECK (status IN ('applying','applied','error','undoing','undone')),
     error TEXT,
     created_at TEXT NOT NULL,
     applied_at TEXT,
     undone_at TEXT
   );
   CREATE INDEX price_changes_item ON price_changes(item_id);
   CREATE INDEX price_changes_product ON price_changes(product_id);`,
  // v6 — pricing rule for profiles created before it existed (Tobaki prices are final, with VAT)
  `UPDATE suppliers SET profile_json = json_set(profile_json, '$.pricing',
     json('{"priceType":"gross","markupPct":0,"vatPct":24,"rounding":"none"}'))
     WHERE json_extract(profile_json, '$.pricing') IS NULL;`,
  // v7 — full shop code with invoice prefix ("501-TTG02") per line + suggested one; Tobaki reads price-list tables
  `ALTER TABLE scan_items ADD COLUMN oc_code TEXT;
   ALTER TABLE scan_items ADD COLUMN oc_code_hint TEXT;
   UPDATE suppliers SET profile_json = json_set(profile_json, '$.detectMode', 'table', '$.pricePick', 'last', '$.ocCodePrefix', json('true'))
     WHERE id = 'tobaki' AND json_extract(profile_json, '$.detectMode') IS NULL;`,
  // v8 — every other supplier reads its catalogue as a table (code column / description / price) too
  `UPDATE suppliers SET profile_json = json_set(profile_json, '$.detectMode', 'table', '$.pricePick', 'last', '$.ocCodePrefix', json('false'))
     WHERE json_extract(profile_json, '$.detectMode') IS NULL;`,
  // v9 — manufacturer logo changes (the approved exception on existing manufacturers), kept for undo
  `CREATE TABLE manufacturer_logo_changes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     manufacturer_id INTEGER NOT NULL,
     name TEXT NOT NULL,
     old_image TEXT NOT NULL,
     new_image TEXT,
     source TEXT,
     status TEXT NOT NULL,            -- applied | undone | failed
     error TEXT,
     created_at TEXT NOT NULL,
     undone_at TEXT
   );
   CREATE INDEX idx_mlc_manufacturer ON manufacturer_logo_changes(manufacturer_id, id);`,
  // v10 — price shown on the supplier's product page (for catalogues without prices)
  `ALTER TABLE item_work ADD COLUMN supplier_price_json TEXT;`,
  // v11 — local copy of the shop's product codes (model/sku/status only) for offline "probably exists" hints
  `CREATE TABLE shop_codes (
     product_id INTEGER PRIMARY KEY,
     model TEXT NOT NULL,
     sku TEXT NOT NULL DEFAULT '',
     status INTEGER NOT NULL
   );`,
  // v12 — enabling products CartFlow created (approved exception: status column only), kept for undo
  `CREATE TABLE status_changes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     item_id INTEGER NOT NULL,
     product_id INTEGER NOT NULL,
     model TEXT NOT NULL,
     from_status INTEGER NOT NULL,
     to_status INTEGER NOT NULL,
     status TEXT NOT NULL,            -- applied | undone | failed | already
     error TEXT,
     created_at TEXT NOT NULL,
     undone_at TEXT
   );
   CREATE INDEX idx_status_changes_item ON status_changes(item_id, id);`,
  // v13 — quantity of products CartFlow created (approved: quantity column only), kept for undo;
  // unsent drafts still at quantity 0 start at 10 like new ones (shop owner's request)
  `CREATE TABLE quantity_changes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     item_id INTEGER NOT NULL,
     product_id INTEGER NOT NULL,
     model TEXT NOT NULL,
     from_qty INTEGER NOT NULL,
     to_qty INTEGER NOT NULL,
     status TEXT NOT NULL,            -- applied | undone | failed
     error TEXT,
     created_at TEXT NOT NULL,
     undone_at TEXT
   );
   CREATE INDEX idx_quantity_changes_item ON quantity_changes(item_id, id);
   UPDATE item_work SET fields_json = json_set(fields_json, '$.quantity', 10)
     WHERE send_status IN ('none','error') AND json_extract(fields_json, '$.quantity') = 0;`,
  // v14 — products CartFlow sent with a tax class by mistake: price + tax class fixed together
  // (approved: only these two columns, only CartFlow's own products), kept for undo
  `CREATE TABLE tax_fixes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     item_id INTEGER NOT NULL,
     product_id INTEGER NOT NULL,
     model TEXT NOT NULL,
     from_price REAL NOT NULL,
     from_tax INTEGER NOT NULL,
     to_price REAL NOT NULL,
     to_tax INTEGER NOT NULL,
     status TEXT NOT NULL,            -- applied | undone | failed
     error TEXT,
     created_at TEXT NOT NULL,
     undone_at TEXT
   );
   CREATE INDEX idx_tax_fixes_item ON tax_fixes(item_id, id);`,
  // v15 — what every Anthropic request cost (computed from its usage), for the credit meter:
  // the API has no balance endpoint, so remaining = balance the user typed − spend since then
  `CREATE TABLE ai_spend (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     at TEXT NOT NULL,
     kind TEXT NOT NULL,              -- product | titles | logo
     item_id INTEGER,
     model TEXT NOT NULL,
     input INTEGER NOT NULL,
     cache_write INTEGER NOT NULL,
     cache_read INTEGER NOT NULL,
     output INTEGER NOT NULL,
     web_searches INTEGER NOT NULL DEFAULT 0,
     usd REAL                         -- null: model without a known price
   );
   CREATE INDEX idx_ai_spend_at ON ai_spend(at);`,
  // v16 — which service ran the request (anthropic | vertex): each has its own balance in the meter
  `ALTER TABLE ai_spend ADD COLUMN provider TEXT NOT NULL DEFAULT 'anthropic';`,
];

function open(): DatabaseSync {
  const dir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), getDataDir());
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "cartflow.db"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  migrate(db);

  // One-time seed of the first supplier profile (won't come back if you delete it).
  const seeded = db.prepare("SELECT value FROM meta WHERE key = 'seeded_tobaki'").get();
  if (!seeded) {
    const now = new Date().toISOString();
    db.prepare(
      "INSERT OR IGNORE INTO suppliers (id, name, profile_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).run(TOBAKI_SEED.id, TOBAKI_SEED.name, JSON.stringify(TOBAKI_SEED), now, now);
    db.prepare("INSERT INTO meta (key, value) VALUES ('seeded_tobaki', ?)").run(now);
  }
  return db;
}

function migrate(db: DatabaseSync) {
  const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  for (let v = user_version; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}

// The connection is kept on globalThis so dev hot-reloads don't open a new one each time.
// Because of that, a reload that brings NEW migrations must apply them to the existing connection.
const globalForDb = globalThis as unknown as { __cartflowDb?: DatabaseSync; __cartflowDbVersion?: number };

export function getDb(): DatabaseSync {
  if (!globalForDb.__cartflowDb) {
    globalForDb.__cartflowDb = open();
  } else if (globalForDb.__cartflowDbVersion !== MIGRATIONS.length) {
    migrate(globalForDb.__cartflowDb);
  }
  globalForDb.__cartflowDbVersion = MIGRATIONS.length;
  return globalForDb.__cartflowDb;
}
