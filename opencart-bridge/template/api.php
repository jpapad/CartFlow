<?php
/**
 * CartFlow — OpenCart 3.0.3.6 bridge
 * Installed via Extensions > Installer as  catalog/controller/extension/cartflow_bridge/api.php
 * URL:  index.php?route=extension/cartflow_bridge/api&action=ping
 *
 * GENERATED FILE — built by `npm run bridge:package` from opencart-bridge/template/api.php.
 *
 * Isolation guarantees (why it cannot affect the shop):
 *  - No install.xml / OCMOD modification: no existing OpenCart file is changed.
 *  - Does NOT use OpenCart's $this->db. Reads go through its OWN PDO connection, switched to
 *    READ ONLY, and every read passes through ro_select() (single SELECT only).
 *  - Token is checked before any DB connection is opened.
 *  - The controller exposes only index(); all logic lives in a plain class, so no other
 *    method is reachable as an OpenCart route.
 *  - Errors are caught and returned as a generic JSON message (no SQL/paths leaked).
 *
 * create-product (ONLY when the package was built with --allow-create):
 *  - INSERT-only, into a fixed whitelist of tables (product, product_description,
 *    product_to_store, product_to_category, product_image, seo_url). It never modifies an
 *    existing product.
 *    The ONLY DELETE statements are in undoNewProduct(): if a request fails after it has
 *    inserted its new product, it removes the rows of THAT new product_id (OpenCart 3 tables
 *    are MyISAM, where ROLLBACK does nothing).
 *  - Refuses if the model/sku already exists (checked inside a transaction, under a
 *    named lock, so two parallel requests cannot both create the same code).
 *  - status is ALWAYS 0 (disabled) — the request cannot change that.
 *  - Images are written only under image/catalog/imports/<subfolder>/, never overwrite an
 *    existing file, must be real JPEGs, and are removed again if the DB transaction fails.
 *  - dry_run=true performs every check (code, references, file names, SEO keywords, folder
 *    permissions) and writes NOTHING — no INSERT, no file.
 *
 * update-price (ONLY when the package was built with --allow-price-update):
 *  - The ONLY UPDATE statement in this file. It changes exactly one column (`price`, plus
 *    `date_modified`) of exactly one product, identified by product_id AND model, and only if
 *    the current price still equals the price the user saw (expected_price). Nothing else.
 *  - Undo = the same call with the old price.
 * PHP 7.0+ compatible.
 */

if (!defined('DIR_APPLICATION')) {
    // Direct access to this file (not through OpenCart's index.php).
    http_response_code(404);
    exit;
}

if (!class_exists('CartflowBridgeHalt')) {
    class CartflowBridgeHalt extends Exception
    {
    }
}

if (!class_exists('CartflowBridgeRuntime')) {
    class CartflowBridgeRuntime
    {
        const VERSION = '2.8.0';
        const ALLOW_CREATE = __ALLOW_CREATE__;
        const ALLOW_PRICE_UPDATE = __ALLOW_PRICE_UPDATE__;
        const ALLOW_ACTIVATE = __ALLOW_ACTIVATE__;
        const ALLOW_STOCK = __ALLOW_STOCK__;
        const MODE = (self::ALLOW_CREATE ? 'read+create-new' : 'read-only') . (self::ALLOW_PRICE_UPDATE ? '+price' : '') . (self::ALLOW_ACTIVATE ? '+activate' : '') . (self::ALLOW_STOCK ? '+stock' : '');
        const MAX_IMAGES = 8;
        const MAX_IMAGE_BYTES = 6291456; // 6MB per image
        const MAX_BODY_BYTES = 33554432; // 32MB (8 images × ~1MB base64 is far below)
        const TOKEN_SHA256 = '__TOKEN_SHA256__';
        const REQUIRE_HTTPS = __REQUIRE_HTTPS__;
        const MAX_CODES = 500;
        /** @var string[] */
        private static $allowedIps = array(__ALLOWED_IPS__);

        private $response;
        private $cache;
        /** @var PDO|null */
        private $pdo = null;
        /** @var PDO|null  write connection, opened ONLY by create-product */
        private $rw = null;
        /** product_id created by THIS request whose child tables were verified empty */
        private $cleanPid = 0;
        private $readOnlySession = false;
        private $p = 'oc_';

        public function __construct($response, $cache = null)
        {
            $this->response = $response;
            $this->cache = $cache;
        }

        // ---------------------------------------------------------------- output

        private function send($status, array $payload)
        {
            http_response_code($status);
            $this->response->addHeader('Content-Type: application/json; charset=utf-8');
            $this->response->addHeader('Cache-Control: no-store, no-cache, must-revalidate');
            $this->response->addHeader('X-Robots-Tag: noindex, nofollow');
            $this->response->addHeader('X-Content-Type-Options: nosniff');
            $payload['bridge'] = array('version' => self::VERSION, 'mode' => self::MODE);
            $this->response->setOutput(json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
            throw new CartflowBridgeHalt();
        }

        private function fail($status, $code, $message)
        {
            $this->send($status, array('ok' => false, 'error' => array('code' => $code, 'message' => $message)));
        }

        private function ok($data)
        {
            $this->send(200, array('ok' => true, 'data' => $data));
        }

        // ---------------------------------------------------------------- entry

        public function run()
        {
            try {
                $this->guard();
                $this->connect();
                $this->route();
            } catch (CartflowBridgeHalt $h) {
                // response already prepared
            } catch (Exception $e) {
                $this->internalError($e);
            } catch (Throwable $e) {
                $this->internalError($e);
            }
            $this->pdo = null; // close our own connections; OpenCart's connection was never touched
            $this->rw = null;
        }

        private function internalError($e)
        {
            error_log('[cartflow-bridge] ' . get_class($e) . ': ' . $e->getMessage());
            try {
                $this->fail(500, 'internal_error', 'Internal bridge error (see PHP error log).');
            } catch (CartflowBridgeHalt $h) {
            }
        }

        // ---------------------------------------------------------------- security

        private function isHttps()
        {
            if (!empty($_SERVER['HTTPS']) && strtolower($_SERVER['HTTPS']) !== 'off') return true;
            if (isset($_SERVER['SERVER_PORT']) && (int)$_SERVER['SERVER_PORT'] === 443) return true;
            if (!empty($_SERVER['HTTP_X_FORWARDED_PROTO']) && strtolower($_SERVER['HTTP_X_FORWARDED_PROTO']) === 'https') return true;
            return false;
        }

        private function token()
        {
            $candidates = array();
            if (!empty($_SERVER['HTTP_AUTHORIZATION'])) $candidates[] = $_SERVER['HTTP_AUTHORIZATION'];
            if (!empty($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) $candidates[] = $_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
            if (function_exists('getallheaders')) {
                foreach ((array)getallheaders() as $k => $v) {
                    if (strtolower($k) === 'authorization') $candidates[] = $v;
                }
            }
            foreach ($candidates as $h) {
                if (preg_match('/^\s*Bearer\s+(\S+)\s*$/i', (string)$h, $m)) return $m[1];
            }
            // Many shared hosts (CGI/FastCGI) strip Authorization: accept a custom header too.
            if (!empty($_SERVER['HTTP_X_CARTFLOW_TOKEN'])) return trim($_SERVER['HTTP_X_CARTFLOW_TOKEN']);
            return '';
        }

        private function guard()
        {
            if (!preg_match('/^[a-f0-9]{64}$/', self::TOKEN_SHA256)) {
                $this->fail(500, 'not_configured', 'Bridge token hash is not configured.');
            }
            if (self::REQUIRE_HTTPS && !$this->isHttps()) {
                $this->fail(403, 'https_required', 'HTTPS is required.');
            }
            if (count(self::$allowedIps) > 0) {
                $remote = isset($_SERVER['REMOTE_ADDR']) ? $_SERVER['REMOTE_ADDR'] : '';
                if (!in_array($remote, self::$allowedIps, true)) {
                    usleep(500000);
                    $this->fail(403, 'forbidden', 'Forbidden.');
                }
            }
            $t = $this->token();
            if ($t === '' || strlen($t) < 32 || !hash_equals(self::TOKEN_SHA256, hash('sha256', $t))) {
                usleep(random_int(400000, 900000)); // slow down guessing
                $this->fail(401, 'unauthorized', 'Unauthorized.');
            }
        }

        // ---------------------------------------------------------------- database (own, read-only)

        private function connect()
        {
            if (!extension_loaded('pdo_mysql')) {
                $this->fail(500, 'missing_extension', 'PHP extension pdo_mysql is required.');
            }
            if (!defined('DB_HOSTNAME') || !defined('DB_DATABASE') || !defined('DB_PREFIX')) {
                $this->fail(500, 'not_configured', 'OpenCart DB constants not found.');
            }
            if (!preg_match('/^[A-Za-z0-9_]*$/', DB_PREFIX)) {
                $this->fail(500, 'not_configured', 'Invalid DB prefix.');
            }
            $this->p = DB_PREFIX;
            $this->pdo = $this->newPdo();
            // Affects ONLY this private connection.
            try {
                $this->pdo->exec("SET SESSION TRANSACTION READ ONLY");
                $this->readOnlySession = true;
            } catch (Exception $e) {
            }
            try {
                $this->pdo->exec("SET SESSION group_concat_max_len = 65535");
            } catch (Exception $e) {
            }
        }

        private function newPdo()
        {
            $port = defined('DB_PORT') ? (int)DB_PORT : 3306;
            return new PDO(
                'mysql:host=' . DB_HOSTNAME . ';port=' . $port . ';dbname=' . DB_DATABASE . ';charset=utf8',
                DB_USERNAME,
                DB_PASSWORD,
                array(
                    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                    PDO::ATTR_EMULATE_PREPARES => false,
                    PDO::ATTR_PERSISTENT => false,
                )
            );
        }

        /** The ONLY way this bridge reads data. Rejects anything that is not a single SELECT. */
        private function ro_select($sql, array $params = array())
        {
            $sql = ltrim($sql);
            if (!preg_match('/^SELECT\s/i', $sql)) throw new RuntimeException('non-SELECT statement rejected');
            if (strpos($sql, ';') !== false) throw new RuntimeException('multiple statements rejected');
            if (preg_match('/\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE|CREATE|GRANT|RENAME|LOCK|OUTFILE|DUMPFILE|LOAD_FILE)\b/i', $sql)) {
                throw new RuntimeException('forbidden keyword');
            }
            $st = $this->pdo->prepare($sql);
            $st->execute(array_values($params));
            return $st->fetchAll();
        }

        private static function ints(array $rows, array $fields)
        {
            foreach ($rows as &$r) {
                foreach ($fields as $f) {
                    if (array_key_exists($f, $r) && $r[$f] !== null) $r[$f] = (int)$r[$f];
                }
            }
            unset($r);
            return $rows;
        }

        private static function dec($s)
        {
            return $s === null ? null : html_entity_decode((string)$s, ENT_QUOTES, 'UTF-8');
        }

        // ---------------------------------------------------------------- actions

        private function route()
        {
            $action = isset($_GET['action']) ? (string)$_GET['action'] : '';
            switch ($action) {
                case 'ping':
                    $this->ok($this->ping());
                    break;
                case 'languages':
                    $this->ok($this->languages());
                    break;
                case 'categories':
                    $this->ok($this->categories());
                    break;
                case 'manufacturers':
                    $this->ok($this->manufacturers());
                    break;
                case 'tax-classes':
                    $this->ok($this->taxClasses());
                    break;
                case 'stock-statuses':
                    $this->ok($this->stockStatuses());
                    break;
                case 'stores':
                    $this->ok($this->stores());
                    break;
                case 'reference':
                    $this->ok(array_merge(
                        $this->languages(),
                        $this->categories(),
                        $this->manufacturers(),
                        $this->taxClasses(),
                        $this->stockStatuses(),
                        $this->stores()
                    ));
                    break;
                case 'check-skus':
                    $this->ok($this->checkSkus());
                    break;
                case 'product-codes':
                    $this->ok($this->productCodes());
                    break;
                case 'create-product':
                    if (!self::ALLOW_CREATE) {
                        $this->fail(403, 'create_disabled', 'This bridge package is read-only (build it with --allow-create).');
                    }
                    $this->ok($this->createProduct());
                    break;
                case 'create-manufacturer':
                    if (!self::ALLOW_CREATE) {
                        $this->fail(403, 'create_disabled', 'This bridge package is read-only (build it with --allow-create).');
                    }
                    $this->ok($this->createManufacturer());
                    break;
                case 'set-manufacturer-image':
                    if (!self::ALLOW_CREATE) {
                        $this->fail(403, 'create_disabled', 'This bridge package is read-only (build it with --allow-create).');
                    }
                    $this->ok($this->setManufacturerImage());
                    break;
                case 'set-quantity':
                    if (!self::ALLOW_STOCK) {
                        $this->fail(403, 'stock_disabled', 'Quantity changes are disabled (build the package with --allow-stock).');
                    }
                    $this->ok($this->setQuantity());
                    break;
                case 'set-status':
                    if (!self::ALLOW_ACTIVATE) {
                        $this->fail(403, 'activate_disabled', 'Status changes are disabled (build the package with --allow-activate).');
                    }
                    $this->ok($this->setStatus());
                    break;
                case 'set-price-tax':
                    if (!self::ALLOW_PRICE_UPDATE) {
                        $this->fail(403, 'price_update_disabled', 'Price changes are disabled (build the package with --allow-price-update).');
                    }
                    $this->ok($this->setPriceTax());
                    break;
                case 'update-price':
                    if (!self::ALLOW_PRICE_UPDATE) {
                        $this->fail(403, 'price_update_disabled', 'Price changes are disabled (build the package with --allow-price-update).');
                    }
                    $this->ok($this->updatePrice());
                    break;
                default:
                    $this->fail(404, 'unknown_action', 'Unknown action.');
            }
        }

        private function ping()
        {
            $v = $this->ro_select("SELECT VERSION() AS v");
            $c = $this->ro_select("SELECT COUNT(*) AS c FROM `" . $this->p . "product`");
            return array(
                'php' => PHP_VERSION,
                'mysql' => $v[0]['v'],
                'db_prefix' => $this->p,
                'read_only_session' => $this->readOnlySession,
                'product_count' => (int)$c[0]['c'],
                'server_time' => date('c'),
                'opencart_version' => defined('VERSION') ? VERSION : null,
                'allow_create' => self::ALLOW_CREATE,
                'allow_price_update' => self::ALLOW_PRICE_UPDATE,
                'allow_activate' => self::ALLOW_ACTIVATE,
                'allow_stock' => self::ALLOW_STOCK,
                'image_dir_writable' => self::ALLOW_CREATE && defined('DIR_IMAGE') ? is_writable(DIR_IMAGE . 'catalog/') : null,
            );
        }

        private function languages()
        {
            $rows = self::ints(
                $this->ro_select("SELECT language_id, name, code, locale, status, sort_order FROM `" . $this->p . "language` ORDER BY sort_order, language_id"),
                array('language_id', 'status', 'sort_order')
            );
            $def = $this->ro_select("SELECT `value` FROM `" . $this->p . "setting` WHERE store_id = 0 AND `key` = 'config_language' LIMIT 1");
            $code = $def ? $def[0]['value'] : null;
            $id = null;
            foreach ($rows as $r) {
                if ($r['code'] === $code) $id = $r['language_id'];
            }
            return array('languages' => $rows, 'default_language_id' => $id, 'default_language_code' => $code);
        }

        private function categories()
        {
            // Same approach as OpenCart 3 admin model/catalog/category.php::getCategories()
            $rows = $this->ro_select(
                "SELECT cp.category_id, cd2.language_id, cd2.name,
                        GROUP_CONCAT(cd1.name ORDER BY cp.level SEPARATOR ' > ') AS path,
                        GROUP_CONCAT(cp.path_id ORDER BY cp.level SEPARATOR ',') AS path_ids,
                        c1.parent_id, c1.status, c1.sort_order, c1.top
                 FROM `" . $this->p . "category_path` cp
                 LEFT JOIN `" . $this->p . "category` c1 ON (cp.category_id = c1.category_id)
                 LEFT JOIN `" . $this->p . "category_description` cd1 ON (cp.path_id = cd1.category_id)
                 LEFT JOIN `" . $this->p . "category_description` cd2 ON (cp.category_id = cd2.category_id)
                 WHERE cd1.language_id = cd2.language_id
                 GROUP BY cp.category_id, cd2.language_id
                 ORDER BY cd2.language_id, path"
            );
            $rows = self::ints($rows, array('category_id', 'language_id', 'parent_id', 'status', 'sort_order', 'top'));
            $map = array();
            foreach ($this->ro_select("SELECT category_id, store_id FROM `" . $this->p . "category_to_store`") as $s) {
                $map[(int)$s['category_id']][] = (int)$s['store_id'];
            }
            foreach ($rows as &$r) {
                $r['name'] = self::dec($r['name']);
                $r['path'] = self::dec($r['path']);
                $r['path_ids'] = array_map('intval', explode(',', (string)$r['path_ids']));
                $r['store_ids'] = isset($map[$r['category_id']]) ? $map[$r['category_id']] : array();
            }
            unset($r);
            return array('categories' => $rows);
        }

        /**
         * READ-ONLY: model/sku/status of every product, in pages ordered by product_id, so CartFlow
         * can keep a local list for a rough "probably exists" hint while it works offline.
         * No names, prices or customer/order data.
         */
        private function productCodes()
        {
            $after = isset($_GET['after']) ? max(0, (int)$_GET['after']) : 0;
            $limit = isset($_GET['limit']) ? (int)$_GET['limit'] : 5000;
            if ($limit < 1 || $limit > 10000) $limit = 5000;
            $rows = self::ints(
                $this->ro_select(
                    "SELECT product_id, model, sku, status FROM `" . $this->p . "product` WHERE product_id > ? ORDER BY product_id LIMIT " . (int)$limit,
                    array($after)
                ),
                array('product_id', 'status')
            );
            foreach ($rows as &$r) {
                $r['model'] = self::dec($r['model']);
                $r['sku'] = self::dec($r['sku']);
            }
            unset($r);
            $last = count($rows) ? $rows[count($rows) - 1]['product_id'] : null;
            return array('products' => $rows, 'next_after' => count($rows) === $limit ? $last : null);
        }

        private function manufacturers()
        {
            $rows = self::ints(
                $this->ro_select("SELECT manufacturer_id, name, image, sort_order FROM `" . $this->p . "manufacturer` ORDER BY name"),
                array('manufacturer_id', 'sort_order')
            );
            foreach ($rows as &$r) {
                $r['name'] = self::dec($r['name']);
                $r['image'] = (string)$r['image'];
            }
            unset($r);
            return array('manufacturers' => $rows);
        }

        private function taxClasses()
        {
            $classes = self::ints(
                $this->ro_select("SELECT tax_class_id, title, description FROM `" . $this->p . "tax_class` ORDER BY title"),
                array('tax_class_id')
            );
            $by = array();
            foreach ($this->ro_select(
                "SELECT tr.tax_class_id, r.tax_rate_id, r.name, r.rate, r.type, tr.based, tr.priority
                 FROM `" . $this->p . "tax_rule` tr
                 JOIN `" . $this->p . "tax_rate` r ON (r.tax_rate_id = tr.tax_rate_id)
                 ORDER BY tr.tax_class_id, tr.priority"
            ) as $r) {
                $by[(int)$r['tax_class_id']][] = array(
                    'tax_rate_id' => (int)$r['tax_rate_id'],
                    'name' => $r['name'],
                    'rate' => (float)$r['rate'],
                    'type' => $r['type'],
                    'based' => $r['based'],
                    'priority' => (int)$r['priority'],
                );
            }
            foreach ($classes as &$c) $c['rates'] = isset($by[$c['tax_class_id']]) ? $by[$c['tax_class_id']] : array();
            unset($c);
            return array('tax_classes' => $classes);
        }

        private function stockStatuses()
        {
            return array('stock_statuses' => self::ints(
                $this->ro_select("SELECT stock_status_id, language_id, name FROM `" . $this->p . "stock_status` ORDER BY language_id, name"),
                array('stock_status_id', 'language_id')
            ));
        }

        private function stores()
        {
            $def = $this->ro_select("SELECT `value` FROM `" . $this->p . "setting` WHERE store_id = 0 AND `key` = 'config_name' LIMIT 1");
            $out = array(array('store_id' => 0, 'name' => $def ? $def[0]['value'] : 'Default', 'url' => null));
            foreach ($this->ro_select("SELECT store_id, name, url FROM `" . $this->p . "store` ORDER BY store_id") as $r) {
                $out[] = array('store_id' => (int)$r['store_id'], 'name' => $r['name'], 'url' => $r['url']);
            }
            return array('stores' => $out);
        }

        private function checkSkus()
        {
            if (!isset($_SERVER['REQUEST_METHOD']) || $_SERVER['REQUEST_METHOD'] !== 'POST') {
                $this->fail(405, 'method_not_allowed', 'Use POST.');
            }
            $body = json_decode((string)file_get_contents('php://input', false, null, 0, 512 * 1024), true);
            if (!is_array($body) || !isset($body['codes']) || !is_array($body['codes'])) {
                $this->fail(400, 'bad_request', 'Expected JSON body: {"codes": ["..."]}');
            }
            $set = array();
            foreach ($body['codes'] as $c) {
                if (!is_string($c) && !is_int($c)) continue;
                $c = trim((string)$c);
                if ($c === '' || strlen($c) > 64) continue; // oc_product.model is varchar(64)
                $set[$c] = true;
            }
            $codes = array_keys($set);
            if (count($codes) === 0) return array('results' => array(), 'loose_matches' => array());
            if (count($codes) > self::MAX_CODES) $this->fail(413, 'too_many_codes', 'Max ' . self::MAX_CODES . ' codes per request.');

            $langId = isset($body['language_id']) ? (int)$body['language_id'] : 0;
            if ($langId <= 0) {
                $l = $this->languages();
                $langId = $l['default_language_id'] ? (int)$l['default_language_id'] : 1;
            }

            $ph = implode(',', array_fill(0, count($codes), '?'));
            $rows = $this->ro_select(
                "SELECT p.product_id, p.model, p.sku, p.status, p.price, p.tax_class_id, pd.name
                 FROM `" . $this->p . "product` p
                 LEFT JOIN `" . $this->p . "product_description` pd ON (pd.product_id = p.product_id AND pd.language_id = ?)
                 WHERE p.model IN ($ph) OR p.sku IN ($ph)",
                array_merge(array($langId), $codes, $codes)
            );

            // prefix_match: the shop stores the code with a numeric prefix from the supplier invoice
            // ("501-TTG02" for catalogue code "TTG02"). Also find those (read-only).
            $prefixMatch = !empty($body['prefix_match']);
            $prefixHints = array();
            if ($prefixMatch) {
                $more = $this->ro_select(
                    "SELECT p.product_id, p.model, p.sku, p.status, p.price, p.tax_class_id, pd.name
                     FROM `" . $this->p . "product` p
                     LEFT JOIN `" . $this->p . "product_description` pd ON (pd.product_id = p.product_id AND pd.language_id = ?)
                     WHERE (p.model REGEXP '^[0-9]{1,4}-' AND SUBSTRING(p.model, LOCATE('-', p.model) + 1) IN ($ph))
                        OR (p.sku REGEXP '^[0-9]{1,4}-' AND SUBSTRING(p.sku, LOCATE('-', p.sku) + 1) IN ($ph))",
                    array_merge(array($langId), $codes, $codes)
                );
                $seen = array();
                foreach ($rows as $r) $seen[(int)$r['product_id']] = true;
                foreach ($more as $r) {
                    if (!isset($seen[(int)$r['product_id']])) $rows[] = $r;
                    $seen[(int)$r['product_id']] = true;
                }
                // which prefix each code family (leading letters, e.g. "TTG") uses in the shop
                $families = array();
                foreach ($codes as $c) {
                    if (preg_match('/^([A-Za-z]+)\d/', $c, $m)) $families[strtoupper($m[1])] = true;
                }
                if ($families) {
                    foreach ($this->ro_select("SELECT model FROM `" . $this->p . "product` WHERE model REGEXP '^[0-9]{1,4}-[A-Za-z]'") as $r) {
                        if (!preg_match('/^(\d{1,4})-([A-Za-z]+)\d/', (string)$r['model'], $m)) continue;
                        $f = strtoupper($m[2]);
                        if (!isset($families[$f])) continue;
                        if (!isset($prefixHints[$f][$m[1]])) $prefixHints[$f][$m[1]] = 0;
                        $prefixHints[$f][$m[1]]++;
                    }
                }
            }

            $specials = $this->activeSpecials(array_map(function ($r) { return (int)$r['product_id']; }, $rows));

            $results = array();
            $attributed = array();
            foreach ($codes as $code) {
                $needle = mb_strtolower(rtrim($code), 'UTF-8');
                $matches = array();
                foreach ($rows as $i => $r) {
                    $onModel = mb_strtolower(rtrim((string)$r['model']), 'UTF-8') === $needle;
                    $onSku = mb_strtolower(rtrim((string)$r['sku']), 'UTF-8') === $needle;
                    $onPrefix = false;
                    if (!$onModel && !$onSku && $prefixMatch) {
                        foreach (array($r['model'], $r['sku']) as $v) {
                            if (preg_match('/^\d{1,4}-(.+)$/s', rtrim((string)$v), $m) && mb_strtolower($m[1], 'UTF-8') === $needle) $onPrefix = true;
                        }
                    }
                    if (!$onModel && !$onSku && !$onPrefix) continue;
                    $attributed[$i] = true;
                    $matches[] = array(
                        'product_id' => (int)$r['product_id'],
                        'model' => $r['model'],
                        'sku' => $r['sku'],
                        'status' => (int)$r['status'],
                        'name' => self::dec($r['name']),
                        'price' => (float)$r['price'],
                        'tax_class_id' => (int)$r['tax_class_id'],
                        'special' => isset($specials[(int)$r['product_id']]) ? $specials[(int)$r['product_id']] : null,
                        'matched_on' => $onModel && $onSku ? 'model+sku' : ($onModel ? 'model' : ($onSku ? 'sku' : 'prefix')),
                    );
                }
                $results[] = array('code' => $code, 'exists' => count($matches) > 0, 'matches' => $matches);
            }
            // Rows MySQL matched (case/accent-insensitive collation) but not attributable exactly.
            $loose = array();
            foreach ($rows as $i => $r) {
                if (isset($attributed[$i])) continue;
                $loose[] = array(
                    'product_id' => (int)$r['product_id'],
                    'model' => $r['model'],
                    'sku' => $r['sku'],
                    'status' => (int)$r['status'],
                    'name' => self::dec($r['name']),
                );
            }
            $hints = array();
            foreach ($prefixHints as $f => $counts) {
                arsort($counts);
                $hints[$f] = array();
                foreach ($counts as $pf => $n) $hints[$f][] = array('prefix' => (string)$pf, 'count' => $n);
            }
            return array('language_id' => $langId, 'results' => $results, 'loose_matches' => $loose, 'prefix_hints' => (object)$hints);
        }

        /** Active special price per product for the default customer group (same rules as the storefront). */
        private function activeSpecials(array $ids)
        {
            $ids = array_values(array_unique(array_filter($ids)));
            if (count($ids) === 0) return array();
            $g = $this->ro_select("SELECT `value` FROM `" . $this->p . "setting` WHERE store_id = 0 AND `key` = 'config_customer_group_id' LIMIT 1");
            $group = $g ? (int)$g[0]['value'] : 1;
            $ph = implode(',', array_fill(0, count($ids), '?'));
            $rows = $this->ro_select(
                "SELECT product_id, price, date_start, date_end FROM `" . $this->p . "product_special`
                 WHERE product_id IN ($ph) AND customer_group_id = ?
                   AND (date_start = '0000-00-00' OR date_start < NOW())
                   AND (date_end = '0000-00-00' OR date_end > NOW())
                 ORDER BY product_id, priority ASC, price ASC",
                array_merge($ids, array($group))
            );
            $out = array();
            foreach ($rows as $r) {
                $id = (int)$r['product_id'];
                if (isset($out[$id])) continue;
                $out[$id] = array(
                    'price' => (float)$r['price'],
                    'date_end' => $r['date_end'] === '0000-00-00' ? null : $r['date_end'],
                );
            }
            return $out;
        }

        // ================================================================ update-price (price column only)

        private function updatePrice()
        {
            if (!isset($_SERVER['REQUEST_METHOD']) || $_SERVER['REQUEST_METHOD'] !== 'POST') {
                $this->fail(405, 'method_not_allowed', 'Use POST.');
            }
            $b = json_decode((string)file_get_contents('php://input', false, null, 0, 16384), true);
            if (!is_array($b)) $this->fail(400, 'bad_request', 'Invalid JSON.');
            try {
                $pid = isset($b['product_id']) && is_int($b['product_id']) ? $b['product_id'] : 0;
                if ($pid <= 0) throw new InvalidArgumentException('product_id is required');
                $model = self::str($b, 'model', 64, true);
                foreach (array('expected_price', 'new_price') as $k) {
                    if (!isset($b[$k]) || !is_numeric($b[$k]) || (float)$b[$k] < 0 || (float)$b[$k] > 9999999) throw new InvalidArgumentException("invalid $k");
                }
                $expected = round((float)$b['expected_price'], 4);
                $new = round((float)$b['new_price'], 4);
                if ($new <= 0) throw new InvalidArgumentException('new_price must be > 0');
                $dryRun = !empty($b['dry_run']);
            } catch (InvalidArgumentException $e) {
                $this->fail(422, 'validation', $e->getMessage());
            }

            $this->rw = $this->newPdo();
            $this->rw->exec("SET SESSION sql_mode = 'NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'");
            $cur = $this->rwAll("SELECT product_id, model, price FROM `" . $this->p . "product` WHERE product_id = ?", array($pid));
            if (!$cur) $this->fail(404, 'not_found', 'Product not found.');
            if ((string)$cur[0]['model'] !== $model) $this->fail(409, 'model_mismatch', 'The product model does not match.');
            $old = round((float)$cur[0]['price'], 4);
            if (abs($old - $expected) > 0.00005) {
                $this->send(409, array('ok' => false, 'error' => array('code' => 'price_changed', 'message' => 'The price changed in the meantime (now ' . $old . ').'), 'current_price' => $old));
            }
            if (abs($old - $new) <= 0.00005) $this->fail(422, 'no_change', 'The new price equals the current price.');
            if ($dryRun) return array('dry_run' => true, 'product_id' => $pid, 'old_price' => $old, 'new_price' => $new);

            // Single atomic statement, conditional on the price still being the one we read.
            $st = $this->rw->prepare(
                "UPDATE `" . $this->p . "product` SET price = ?, date_modified = NOW()
                 WHERE product_id = ? AND model = ? AND ABS(price - ?) <= 0.00005 LIMIT 1"
            );
            $st->execute(array($new, $pid, $model, $expected));
            if ($st->rowCount() !== 1) $this->fail(409, 'price_changed', 'The price changed in the meantime.');

            if ($this->cache) {
                try {
                    $this->cache->delete('product');
                } catch (Exception $e) {
                }
            }
            return array('dry_run' => false, 'product_id' => $pid, 'old_price' => $old, 'new_price' => $new);
        }

        /**
         * set-price-tax: price + tax_class_id of ONE product, nothing else. Used by CartFlow only for
         * products it created itself with a tax class by mistake (net price + class → final price, no
         * class) and for the undo. Conditional: only if model, price and tax class are still `from`.
         */
        private function setPriceTax()
        {
            if (!isset($_SERVER['REQUEST_METHOD']) || $_SERVER['REQUEST_METHOD'] !== 'POST') {
                $this->fail(405, 'method_not_allowed', 'Use POST.');
            }
            $b = json_decode((string)file_get_contents('php://input', false, null, 0, 16384), true);
            if (!is_array($b)) $this->fail(400, 'bad_request', 'Invalid JSON.');
            try {
                $pid = isset($b['product_id']) && is_int($b['product_id']) ? $b['product_id'] : 0;
                if ($pid <= 0) throw new InvalidArgumentException('product_id is required');
                $model = self::str($b, 'model', 64, true);
                foreach (array('from_price', 'to_price') as $k) {
                    if (!isset($b[$k]) || !is_numeric($b[$k]) || (float)$b[$k] <= 0 || (float)$b[$k] > 9999999) throw new InvalidArgumentException("invalid $k");
                }
                foreach (array('from_tax_class_id', 'to_tax_class_id') as $k) {
                    if (!isset($b[$k]) || !is_int($b[$k]) || $b[$k] < 0) throw new InvalidArgumentException("invalid $k");
                }
                $fromPrice = round((float)$b['from_price'], 4);
                $toPrice = round((float)$b['to_price'], 4);
                $fromTax = $b['from_tax_class_id'];
                $toTax = $b['to_tax_class_id'];
                if ($fromTax === $toTax) throw new InvalidArgumentException('the tax class must change');
                $dryRun = !empty($b['dry_run']);
            } catch (InvalidArgumentException $e) {
                $this->fail(422, 'validation', $e->getMessage());
            }

            $this->rw = $this->newPdo();
            $this->rw->exec("SET SESSION sql_mode = 'NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'");
            if ($toTax > 0 && !$this->rwAll("SELECT tax_class_id FROM `" . $this->p . "tax_class` WHERE tax_class_id = ?", array($toTax))) {
                $this->fail(422, 'validation', 'Unknown tax class.');
            }
            $cur = $this->rwAll("SELECT product_id, model, price, tax_class_id FROM `" . $this->p . "product` WHERE product_id = ?", array($pid));
            if (!$cur) $this->fail(404, 'not_found', 'Product not found.');
            if ((string)$cur[0]['model'] !== $model) $this->fail(409, 'model_mismatch', 'The product model does not match.');
            $nowPrice = round((float)$cur[0]['price'], 4);
            $nowTax = (int)$cur[0]['tax_class_id'];
            if (abs($nowPrice - $fromPrice) > 0.00005 || $nowTax !== $fromTax) {
                $this->send(409, array(
                    'ok' => false,
                    'error' => array('code' => 'price_tax_changed', 'message' => 'Changed in the meantime (now price ' . $nowPrice . ', tax class ' . $nowTax . ').'),
                    'current_price' => $nowPrice,
                    'current_tax_class_id' => $nowTax,
                ));
            }
            if ($dryRun) return array('dry_run' => true, 'product_id' => $pid, 'from_price' => $nowPrice, 'to_price' => $toPrice, 'from_tax_class_id' => $nowTax, 'to_tax_class_id' => $toTax);

            $st = $this->rw->prepare(
                "UPDATE `" . $this->p . "product` SET price = ?, tax_class_id = ?, date_modified = NOW()
                 WHERE product_id = ? AND model = ? AND tax_class_id = ? AND ABS(price - ?) <= 0.00005 LIMIT 1"
            );
            $st->execute(array($toPrice, $toTax, $pid, $model, $fromTax, $fromPrice));
            if ($st->rowCount() !== 1) $this->fail(409, 'price_tax_changed', 'Changed in the meantime.');

            if ($this->cache) {
                try {
                    $this->cache->delete('product');
                } catch (Exception $e) {
                }
            }
            return array('dry_run' => false, 'product_id' => $pid, 'from_price' => $nowPrice, 'to_price' => $toPrice, 'from_tax_class_id' => $nowTax, 'to_tax_class_id' => $toTax);
        }

        /**
         * set-status: enables (1) or disables (0) ONE product — the `status` column only, nothing else.
         * Conditional: changes it only if model matches and the status is still `from` (never
         * overrides something changed in the admin meanwhile). CartFlow calls it only for products
         * it created itself, and only after the user confirmed.
         */
        private function setStatus()
        {
            if (!isset($_SERVER['REQUEST_METHOD']) || $_SERVER['REQUEST_METHOD'] !== 'POST') {
                $this->fail(405, 'method_not_allowed', 'Use POST.');
            }
            $b = json_decode((string)file_get_contents('php://input', false, null, 0, 16384), true);
            if (!is_array($b)) $this->fail(400, 'bad_request', 'Invalid JSON.');
            try {
                $pid = isset($b['product_id']) && is_int($b['product_id']) ? $b['product_id'] : 0;
                if ($pid <= 0) throw new InvalidArgumentException('product_id is required');
                $model = self::str($b, 'model', 64, true);
                $from = isset($b['from']) && ($b['from'] === 0 || $b['from'] === 1) ? $b['from'] : -1;
                $to = isset($b['to']) && ($b['to'] === 0 || $b['to'] === 1) ? $b['to'] : -1;
                if ($from < 0 || $to < 0 || $from === $to) throw new InvalidArgumentException('from/to must be 0 or 1 and differ');
                $dryRun = !empty($b['dry_run']);
            } catch (InvalidArgumentException $e) {
                $this->fail(422, 'validation', $e->getMessage());
            }

            $this->rw = $this->newPdo();
            $this->rw->exec("SET SESSION sql_mode = 'NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'");
            $cur = $this->rwAll("SELECT product_id, model, status FROM `" . $this->p . "product` WHERE product_id = ?", array($pid));
            if (!$cur) $this->fail(404, 'not_found', 'Product not found.');
            if ((string)$cur[0]['model'] !== $model) $this->fail(409, 'model_mismatch', 'The product model does not match.');
            $now = (int)$cur[0]['status'];
            if ($now !== $from) {
                $this->send(409, array('ok' => false, 'error' => array('code' => 'status_changed', 'message' => 'The status is already ' . $now . '.'), 'current_status' => $now));
            }
            if ($dryRun) return array('dry_run' => true, 'product_id' => $pid, 'from' => $from, 'to' => $to);

            $st = $this->rw->prepare(
                "UPDATE `" . $this->p . "product` SET status = ?, date_modified = NOW()
                 WHERE product_id = ? AND model = ? AND status = ? LIMIT 1"
            );
            $st->execute(array($to, $pid, $model, $from));
            if ($st->rowCount() !== 1) $this->fail(409, 'status_changed', 'The status changed in the meantime.');

            if ($this->cache) {
                try {
                    $this->cache->delete('product');
                } catch (Exception $e) {
                }
            }
            return array('dry_run' => false, 'product_id' => $pid, 'from' => $from, 'to' => $to);
        }

        /**
         * Sets the quantity of ONE product (quantity column only), only if it still equals `from`.
         * CartFlow calls it only for products it created itself.
         */
        private function setQuantity()
        {
            if (!isset($_SERVER['REQUEST_METHOD']) || $_SERVER['REQUEST_METHOD'] !== 'POST') {
                $this->fail(405, 'method_not_allowed', 'Use POST.');
            }
            $b = json_decode((string)file_get_contents('php://input', false, null, 0, 16384), true);
            if (!is_array($b)) $this->fail(400, 'bad_request', 'Invalid JSON.');
            try {
                $pid = isset($b['product_id']) && is_int($b['product_id']) ? $b['product_id'] : 0;
                if ($pid <= 0) throw new InvalidArgumentException('product_id is required');
                $model = self::str($b, 'model', 64, true);
                $from = isset($b['from']) && is_int($b['from']) ? $b['from'] : null;
                $to = isset($b['to']) && is_int($b['to']) ? $b['to'] : null;
                if ($from === null || $to === null) throw new InvalidArgumentException('from/to must be integers');
                if ($to < 0 || $to > 100000) throw new InvalidArgumentException('to must be between 0 and 100000');
                if ($from === $to) throw new InvalidArgumentException('from and to must differ');
                $dryRun = !empty($b['dry_run']);
            } catch (InvalidArgumentException $e) {
                $this->fail(422, 'validation', $e->getMessage());
            }

            $this->rw = $this->newPdo();
            $this->rw->exec("SET SESSION sql_mode = 'NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'");
            $cur = $this->rwAll("SELECT product_id, model, quantity FROM `" . $this->p . "product` WHERE product_id = ?", array($pid));
            if (!$cur) $this->fail(404, 'not_found', 'Product not found.');
            if ((string)$cur[0]['model'] !== $model) $this->fail(409, 'model_mismatch', 'The product model does not match.');
            $now = (int)$cur[0]['quantity'];
            if ($now !== $from) {
                $this->send(409, array('ok' => false, 'error' => array('code' => 'quantity_changed', 'message' => 'The quantity is now ' . $now . '.'), 'current_quantity' => $now));
            }
            if ($dryRun) return array('dry_run' => true, 'product_id' => $pid, 'from' => $from, 'to' => $to);

            $st = $this->rw->prepare(
                "UPDATE `" . $this->p . "product` SET quantity = ?, date_modified = NOW()
                 WHERE product_id = ? AND model = ? AND quantity = ? LIMIT 1"
            );
            $st->execute(array($to, $pid, $model, $from));
            if ($st->rowCount() !== 1) $this->fail(409, 'quantity_changed', 'The quantity changed in the meantime.');

            if ($this->cache) {
                try {
                    $this->cache->delete('product');
                } catch (Exception $e) {
                }
            }
            return array('dry_run' => false, 'product_id' => $pid, 'from' => $from, 'to' => $to);
        }

        // ================================================================ create-product (INSERT-only)

        // ================================================================ create-manufacturer (INSERT-only)

        /** Name key for duplicate checks: no HTML entities, upper case, no accents, Greek look-alikes → Latin, letters/digits only. */
        private static function nameKey($s)
        {
            $s = html_entity_decode((string)$s, ENT_QUOTES, 'UTF-8');
            $s = mb_strtoupper($s, 'UTF-8');
            // two passes: strtr() never re-replaces its own output
            $s = strtr($s, array('Ά' => 'Α', 'Έ' => 'Ε', 'Ή' => 'Η', 'Ί' => 'Ι', 'Ϊ' => 'Ι', 'Ό' => 'Ο', 'Ύ' => 'Υ', 'Ϋ' => 'Υ', 'Ώ' => 'Ω'));
            $s = strtr($s, array(
                'Α' => 'A', 'Β' => 'B', 'Ε' => 'E', 'Ζ' => 'Z', 'Η' => 'H', 'Ι' => 'I', 'Κ' => 'K', 'Μ' => 'M', 'Ν' => 'N',
                'Ο' => 'O', 'Ρ' => 'P', 'Τ' => 'T', 'Υ' => 'Y', 'Χ' => 'X',
            ));
            return preg_replace('/[^\p{L}\p{N}]+/u', '', $s);
        }

        /**
         * Creates ONE new manufacturer (name, all requested stores, SEO keyword when the name has Latin letters).
         * Refuses (409 already_exists) when a manufacturer with the same name key exists. Never updates anything.
         */
        private function createManufacturer()
        {
            if (!isset($_SERVER['REQUEST_METHOD']) || $_SERVER['REQUEST_METHOD'] !== 'POST') {
                $this->fail(405, 'method_not_allowed', 'Use POST.');
            }
            // The body may carry the logo (base64, max 2 MB binary) → same limit as set-manufacturer-image.
            $raw = (string)file_get_contents('php://input', false, null, 0, 3000001);
            if (strlen($raw) > 3000000) $this->fail(413, 'too_large', 'Request too large (logo max 2MB).');
            $b = json_decode($raw, true);
            if (!is_array($b)) $this->fail(400, 'bad_request', 'Invalid JSON.');
            try {
                $name = self::str($b, 'name', 64, true);
                if (self::nameKey($name) === '') throw new InvalidArgumentException('name must contain letters or digits');
                $storeIds = isset($b['store_ids']) ? self::intList($b, 'store_ids', 1, 20) : array(0);
                $dryRun = !empty($b['dry_run']);
                $logo = isset($b['image']) ? self::logoInput($b['image']) : null;
            } catch (InvalidArgumentException $e) {
                $this->fail(422, 'validation', $e->getMessage());
            }

            $this->rw = $this->newPdo();
            $this->rw->exec("SET SESSION sql_mode = 'NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'");
            $lockName = 'cartflow_create_' . substr(sha1(DB_DATABASE . $this->p), 0, 16);
            $l = $this->rwAll("SELECT GET_LOCK(?, 20) AS l", array($lockName));
            if ((int)$l[0]['l'] !== 1) $this->fail(423, 'locked', 'Another create is in progress, retry.');

            $mid = 0;
            $logoFile = null;
            try {
                $key = self::nameKey($name);
                foreach ($this->rwAll("SELECT manufacturer_id, name FROM `" . $this->p . "manufacturer`") as $r) {
                    if (self::nameKey($r['name']) === $key) {
                        $this->rwAll("SELECT RELEASE_LOCK(?) AS r", array($lockName));
                        $this->send(409, array(
                            'ok' => false,
                            'error' => array('code' => 'already_exists', 'message' => 'A manufacturer with this name already exists.'),
                            'manufacturer_id' => (int)$r['manufacturer_id'],
                            'name' => self::dec($r['name']),
                        ));
                    }
                }
                $storesOk = array_filter($storeIds, function ($x) { return $x !== 0; });
                if (!$this->idsExist('store', 'store_id', array_values($storesOk))) $this->fail(422, 'validation', 'unknown store_id');

                // SEO keyword only for names with Latin letters/digits ("MTX" → "mtx"), unique across seo_url
                $slug = trim(preg_replace('/[^a-z0-9]+/', '-', strtolower($name)), '-');
                $kwPlan = array();
                if ($slug !== '') {
                    $langs = $this->rwAll("SELECT language_id, code FROM `" . $this->p . "language`");
                    $defaultLang = $this->setting('config_language', '');
                    $taken = array();
                    foreach ($storeIds as $sid) {
                        foreach ($langs as $lg) {
                            $base = $lg['code'] === $defaultLang ? $slug : $slug . '-' . preg_replace('/[^a-z0-9]+/', '-', strtolower($lg['code']));
                            if ($sid !== 0) $base .= '-s' . $sid;
                            $kw = $this->uniqueKeyword($base, $taken);
                            $taken[$kw] = true;
                            $kwPlan[] = array('store_id' => $sid, 'language_id' => (int)$lg['language_id'], 'keyword' => $kw);
                        }
                    }
                }

                if ($dryRun) {
                    $this->rwAll("SELECT RELEASE_LOCK(?) AS r", array($lockName));
                    return array('dry_run' => true, 'would_create' => array('name' => $name, 'store_ids' => $storeIds, 'seo_keywords' => $kwPlan, 'image' => $logo !== null));
                }

                $imageRel = $logo !== null ? $this->writeLogo($logo, $name) : '';
                if ($imageRel !== '') $logoFile = DIR_IMAGE . $imageRel;
                $mid = (int)$this->insertRow('manufacturer', array('name' => self::oc($name), 'image' => $imageRel, 'sort_order' => 0));
                if ($mid <= 0) throw new RuntimeException('no manufacturer_id');
                $r1 = $this->rwAll("SELECT COUNT(*) AS c FROM `" . $this->p . "manufacturer_to_store` WHERE manufacturer_id = ?", array($mid));
                $r2 = $this->rwAll("SELECT COUNT(*) AS c FROM `" . $this->p . "seo_url` WHERE `query` = ?", array('manufacturer_id=' . $mid));
                if ((int)$r1[0]['c'] + (int)$r2[0]['c'] > 0) throw new RuntimeException('orphan rows for new manufacturer id');
                foreach ($storeIds as $sid) $this->insertRow('manufacturer_to_store', array('manufacturer_id' => $mid, 'store_id' => $sid));
                foreach ($kwPlan as $k) {
                    $this->insertRow('seo_url', array('store_id' => $k['store_id'], 'language_id' => $k['language_id'], 'query' => 'manufacturer_id=' . $mid, 'keyword' => $k['keyword']));
                }
            } catch (CartflowBridgeHalt $h) {
                $this->rwAll("SELECT RELEASE_LOCK(?) AS r", array($lockName));
                throw $h;
            } catch (Throwable $e) {
                // undo ONLY the rows of the manufacturer this request just created (verified clean above)
                if ($logoFile !== null) @unlink($logoFile);
                if ($mid > 0) {
                    try {
                        $this->rw->prepare("DELETE FROM `" . $this->p . "manufacturer_to_store` WHERE manufacturer_id = ?")->execute(array($mid));
                        $this->rw->prepare("DELETE FROM `" . $this->p . "seo_url` WHERE `query` = ?")->execute(array('manufacturer_id=' . $mid));
                        $this->rw->prepare("DELETE FROM `" . $this->p . "manufacturer` WHERE manufacturer_id = ?")->execute(array($mid));
                    } catch (Throwable $u) {
                        error_log('[cartflow-bridge] undo failed for new manufacturer ' . $mid . ': ' . $u->getMessage());
                    }
                }
                try {
                    $this->rwAll("SELECT RELEASE_LOCK(?) AS r", array($lockName));
                } catch (Throwable $u) {
                }
                error_log('[cartflow-bridge] create-manufacturer: ' . $e->getMessage());
                $this->fail(500, 'create_failed', 'Create failed: ' . $e->getMessage());
            }
            $this->rwAll("SELECT RELEASE_LOCK(?) AS r", array($lockName));
            if ($this->cache) {
                try {
                    $this->cache->delete('manufacturer');
                } catch (Exception $e) {
                }
            }
            return array('dry_run' => false, 'manufacturer_id' => $mid, 'name' => $name, 'image' => $imageRel, 'seo_keywords' => $kwPlan);
        }

        /** {filename?, data_base64} → validated PNG/JPEG bytes. */
        private static function logoInput($im)
        {
            if (!is_array($im)) throw new InvalidArgumentException('invalid image');
            $bin = isset($im['data_base64']) ? base64_decode((string)$im['data_base64'], true) : false;
            if ($bin === false || strlen($bin) === 0) throw new InvalidArgumentException('invalid image data');
            if (strlen($bin) > 2097152) throw new InvalidArgumentException('image too large (max 2MB)');
            $info = @getimagesizefromstring($bin);
            if (!$info || ($info[2] !== IMAGETYPE_PNG && $info[2] !== IMAGETYPE_JPEG) || $info[0] < 16 || $info[1] < 16 || $info[0] > 3000 || $info[1] > 3000) {
                throw new InvalidArgumentException('image must be a PNG or JPEG (16-3000px)');
            }
            return array('bin' => $bin, 'ext' => $info[2] === IMAGETYPE_PNG ? 'png' : 'jpg');
        }

        /** Writes a NEW file in image/catalog/imports/manufacturers/ (never overwrites). Returns the path relative to image/. */
        private function writeLogo(array $logo, $name)
        {
            $relDir = 'catalog/imports/manufacturers/';
            $absDir = DIR_IMAGE . $relDir;
            if (!is_dir($absDir) && !@mkdir($absDir, 0755, true)) throw new RuntimeException('cannot create image folder');
            $realBase = realpath(DIR_IMAGE . 'catalog/imports');
            $realDir = realpath($absDir);
            if ($realBase === false || $realDir === false || strpos($realDir . '/', $realBase . '/') !== 0) throw new RuntimeException('image folder outside catalog/imports');
            $base = trim(preg_replace('/[^a-z0-9]+/', '-', strtolower((string)$name)), '-');
            if ($base === '') $base = 'manufacturer';
            $base = substr($base, 0, 60) . '-logo';
            for ($n = 1; $n <= 99; $n++) {
                $fn = ($n === 1 ? $base : $base . '-' . $n) . '.' . $logo['ext'];
                $fh = @fopen($absDir . $fn, 'xb');
                if ($fh === false) continue; // exists → next name
                $ok = fwrite($fh, $logo['bin']) === strlen($logo['bin']);
                fclose($fh);
                if (!$ok) {
                    @unlink($absDir . $fn);
                    throw new RuntimeException('image write failed');
                }
                @chmod($absDir . $fn, 0644);
                return $relDir . $fn;
            }
            throw new RuntimeException('no free image file name');
        }

        /**
         * The ONE change allowed on an existing manufacturer (user-approved exception): its logo.
         * Conditional: refuses unless manufacturer_id + name match and the current image is still
         * `expected_image` (so a parallel change is never overwritten). The old file is never deleted.
         * New logo: `image` {data_base64} → new file in catalog/imports/manufacturers/.
         * Undo: `restore_image` = the previous value ('' or an existing file under image/catalog/).
         */
        private function setManufacturerImage()
        {
            if (!isset($_SERVER['REQUEST_METHOD']) || $_SERVER['REQUEST_METHOD'] !== 'POST') {
                $this->fail(405, 'method_not_allowed', 'Use POST.');
            }
            $b = json_decode((string)file_get_contents('php://input', false, null, 0, 3000000), true);
            if (!is_array($b)) $this->fail(400, 'bad_request', 'Invalid JSON.');
            try {
                $mid = isset($b['manufacturer_id']) && is_int($b['manufacturer_id']) ? $b['manufacturer_id'] : 0;
                if ($mid <= 0) throw new InvalidArgumentException('manufacturer_id is required');
                $name = self::str($b, 'name', 64, true);
                if (!isset($b['expected_image']) || !is_string($b['expected_image'])) throw new InvalidArgumentException('expected_image is required');
                $expected = (string)$b['expected_image'];
                $logo = null;
                $restore = null;
                if (isset($b['image'])) $logo = self::logoInput($b['image']);
                elseif (isset($b['restore_image']) && is_string($b['restore_image'])) {
                    $restore = (string)$b['restore_image'];
                    if ($restore !== '' && (!preg_match('#^catalog/[A-Za-z0-9 _\-./()]+\.(jpe?g|png|gif|webp)$#i', $restore) || strpos($restore, '..') !== false || !is_file(DIR_IMAGE . $restore))) {
                        throw new InvalidArgumentException('restore_image must be empty or an existing image under image/catalog/');
                    }
                } else throw new InvalidArgumentException('image or restore_image is required');
                $dryRun = !empty($b['dry_run']);
            } catch (InvalidArgumentException $e) {
                $this->fail(422, 'validation', $e->getMessage());
            }

            $this->rw = $this->newPdo();
            $this->rw->exec("SET SESSION sql_mode = 'NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'");
            $cur = $this->rwAll("SELECT manufacturer_id, name, image FROM `" . $this->p . "manufacturer` WHERE manufacturer_id = ?", array($mid));
            if (!$cur) $this->fail(404, 'not_found', 'Manufacturer not found.');
            if (self::nameKey($cur[0]['name']) !== self::nameKey($name)) $this->fail(409, 'name_mismatch', 'The manufacturer name does not match.');
            $old = (string)$cur[0]['image'];
            if ($old !== $expected) {
                $this->send(409, array('ok' => false, 'error' => array('code' => 'image_changed', 'message' => 'The logo changed in the meantime.'), 'current_image' => $old));
            }
            if ($dryRun) return array('dry_run' => true, 'manufacturer_id' => $mid, 'old_image' => $old);

            $new = $logo !== null ? $this->writeLogo($logo, $name) : $restore;
            $st = $this->rw->prepare("UPDATE `" . $this->p . "manufacturer` SET image = ? WHERE manufacturer_id = ? AND image = ? LIMIT 1");
            $st->execute(array($new, $mid, $old));
            if ($st->rowCount() !== 1 && $new !== $old) {
                if ($logo !== null) @unlink(DIR_IMAGE . $new); // our new, unreferenced file
                $this->fail(409, 'image_changed', 'The logo changed in the meantime.');
            }
            if ($this->cache) {
                try {
                    $this->cache->delete('manufacturer');
                } catch (Exception $e) {
                }
            }
            return array('dry_run' => false, 'manufacturer_id' => $mid, 'old_image' => $old, 'new_image' => $new);
        }

        /** Tables create-product / create-manufacturer may INSERT into. Nothing else is ever written. */
        private static $writableTables = array('product', 'product_description', 'product_to_store', 'product_to_category', 'product_image', 'seo_url', 'manufacturer', 'manufacturer_to_store');

        /** Same transformation OpenCart's Request::clean() applies to every admin input. */
        private static function oc($s)
        {
            return trim(htmlspecialchars((string)$s, ENT_COMPAT, 'UTF-8'));
        }

        private function rwAll($sql, array $params = array())
        {
            $st = $this->rw->prepare($sql);
            $st->execute(array_values($params));
            return $st->fetchAll();
        }

        private function columns($table)
        {
            $cols = array();
            foreach ($this->rw->query("SHOW COLUMNS FROM `" . $this->p . $table . "`")->fetchAll() as $c) {
                $cols[$c['Field']] = $c;
            }
            return $cols;
        }

        /** INSERT one row. Unknown keys are ignored; NOT NULL columns without default get a neutral value. */
        private function insertRow($table, array $values)
        {
            if (!in_array($table, self::$writableTables, true)) throw new RuntimeException('table not writable');
            $names = array();
            $params = array();
            foreach ($this->columns($table) as $name => $c) {
                if (!preg_match('/^[A-Za-z0-9_]+$/', $name)) continue;
                if (array_key_exists($name, $values)) {
                    $names[] = '`' . $name . '`';
                    $params[] = $values[$name];
                    continue;
                }
                if (stripos($c['Extra'], 'auto_increment') !== false || $c['Null'] === 'YES' || $c['Default'] !== null) continue;
                $t = strtolower($c['Type']);
                if (preg_match('/^(tinyint|smallint|mediumint|int|bigint|decimal|float|double)/', $t)) $v = 0;
                elseif (strpos($t, 'datetime') === 0 || strpos($t, 'timestamp') === 0) $v = date('Y-m-d H:i:s');
                elseif (strpos($t, 'date') === 0) $v = '0000-00-00';
                else $v = '';
                $names[] = '`' . $name . '`';
                $params[] = $v;
            }
            $sql = "INSERT INTO `" . $this->p . $table . "` (" . implode(', ', $names) . ") VALUES (" . implode(', ', array_fill(0, count($names), '?')) . ")";
            $st = $this->rw->prepare($sql);
            $st->execute($params);
            return $this->rw->lastInsertId();
        }

        private function setting($key, $default)
        {
            $r = $this->rwAll("SELECT `value` FROM `" . $this->p . "setting` WHERE store_id = 0 AND `key` = ? LIMIT 1", array($key));
            return $r ? $r[0]['value'] : $default;
        }

        private function idsExist($table, $col, array $ids)
        {
            if (count($ids) === 0) return true;
            $ph = implode(',', array_fill(0, count($ids), '?'));
            $r = $this->rwAll("SELECT COUNT(DISTINCT `$col`) AS c FROM `" . $this->p . $table . "` WHERE `$col` IN ($ph)", $ids);
            return (int)$r[0]['c'] === count($ids);
        }

        private static function str($a, $k, $max, $required)
        {
            $v = isset($a[$k]) && (is_string($a[$k]) || is_numeric($a[$k])) ? trim((string)$a[$k]) : '';
            if ($required && $v === '') throw new InvalidArgumentException("$k is required");
            if (mb_strlen($v, 'UTF-8') > $max) throw new InvalidArgumentException("$k is too long (max $max)");
            if (preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F]/', $v)) throw new InvalidArgumentException("$k contains control characters");
            return $v;
        }

        private static function intList($a, $k, $min, $max)
        {
            $v = isset($a[$k]) && is_array($a[$k]) ? $a[$k] : array();
            $out = array();
            foreach ($v as $x) {
                if (!is_int($x) && !(is_string($x) && ctype_digit($x))) throw new InvalidArgumentException("$k must contain integers");
                $out[(int)$x] = true;
            }
            $out = array_keys($out);
            if (count($out) < $min || count($out) > $max) throw new InvalidArgumentException("$k must have $min-$max items");
            return $out;
        }

        /**
         * Undo for a request that failed AFTER inserting its new product (MyISAM cannot roll back).
         * Removes ONLY rows of $pid — the product_id this same request just created (verified free
         * of any rows before the children were inserted). Never called for any other id.
         */
        private function undoNewProduct($pid)
        {
            $pid = (int)$pid;
            if ($pid <= 0) return;
            // Child rows only if they were verified empty before we inserted ours.
            if ($this->cleanPid === $pid) {
                foreach (array('product_description', 'product_to_store', 'product_to_category', 'product_image') as $t) {
                    $this->rw->prepare("DELETE FROM `" . $this->p . $t . "` WHERE product_id = ?")->execute(array($pid));
                }
                $this->rw->prepare("DELETE FROM `" . $this->p . "seo_url` WHERE `query` = ?")->execute(array('product_id=' . $pid));
            }
            $this->rw->prepare("DELETE FROM `" . $this->p . "product` WHERE product_id = ? AND status = 0")->execute(array($pid));
        }

        private function abortCreate($pid, $committed, array $written, $lockName)
        {
            $undone = false;
            try {
                if ($this->rw->inTransaction()) $this->rw->rollBack();
                if (!$committed) {
                    foreach ($written as $f) @unlink($f);
                    if ($pid > 0) $this->undoNewProduct($pid);
                    $undone = true;
                }
            } catch (Throwable $e) {
                error_log('[cartflow-bridge] undo failed for new product ' . (int)$pid . ': ' . $e->getMessage());
            }
            try {
                $this->rwAll("SELECT RELEASE_LOCK(?) AS r", array($lockName));
            } catch (Throwable $e) {
            }
            return $undone;
        }

        private function uniqueKeyword($base, array $taken = array())
        {
            for ($i = 1; $i <= 50; $i++) {
                $kw = $i === 1 ? $base : $base . '-' . $i;
                if (isset($taken[$kw])) continue;
                $r = $this->rwAll("SELECT COUNT(*) AS c FROM `" . $this->p . "seo_url` WHERE keyword = ?", array($kw));
                if ((int)$r[0]['c'] === 0) return $kw;
            }
            throw new RuntimeException('could not find a free SEO keyword');
        }

        private function createProduct()
        {
            if (!isset($_SERVER['REQUEST_METHOD']) || $_SERVER['REQUEST_METHOD'] !== 'POST') {
                $this->fail(405, 'method_not_allowed', 'Use POST.');
            }
            if (isset($_SERVER['CONTENT_LENGTH']) && (int)$_SERVER['CONTENT_LENGTH'] > self::MAX_BODY_BYTES) {
                $this->fail(413, 'too_large', 'Request too large.');
            }
            // Read in chunks: file_get_contents() with a max length pre-allocates that whole buffer.
            $raw = '';
            $fh = fopen('php://input', 'rb');
            while ($fh && !feof($fh)) {
                $raw .= (string)fread($fh, 65536);
                if (strlen($raw) > self::MAX_BODY_BYTES) {
                    fclose($fh);
                    $this->fail(413, 'too_large', 'Request too large.');
                }
            }
            if ($fh) fclose($fh);
            if ($raw === '') $this->fail(400, 'empty_body', 'Empty request body (is post_max_size too small?).');
            $b = json_decode($raw, true);
            unset($raw);
            if (!is_array($b)) $this->fail(400, 'bad_request', 'Invalid JSON.');

            // ------------------------------------------------ validate (no DB writes yet)
            try {
                $model = self::str($b, 'model', 64, true);
                $sku = self::str($b, 'sku', 64, true);
                if ($sku !== $model) throw new InvalidArgumentException('sku must equal model');
                // optional supplier catalogue code (without the invoice prefix): model must be it, or "<digits>-" + it
                $catalogCode = self::str($b, 'catalog_code', 64, false);
                if ($catalogCode !== '' && $model !== $catalogCode && !preg_match('/^\d{1,4}-' . preg_quote($catalogCode, '/') . '$/', $model)) {
                    throw new InvalidArgumentException('model must be catalog_code or <digits>-catalog_code');
                }
                $dryRun = !empty($b['dry_run']);
                $categoryIds = self::intList($b, 'category_ids', 1, 10);
                $storeIds = self::intList($b, 'store_ids', 1, 20);
                $manufacturerId = isset($b['manufacturer_id']) ? (int)$b['manufacturer_id'] : 0;
                $taxClassId = isset($b['tax_class_id']) ? (int)$b['tax_class_id'] : 0;
                $stockStatusId = isset($b['stock_status_id']) ? (int)$b['stock_status_id'] : 0;
                if (!isset($b['price']) || !is_numeric($b['price']) || (float)$b['price'] < 0 || (float)$b['price'] > 9999999) throw new InvalidArgumentException('invalid price');
                $price = round((float)$b['price'], 4);
                $quantity = isset($b['quantity']) ? (int)$b['quantity'] : 0;
                if ($quantity < 0 || $quantity > 1000000) throw new InvalidArgumentException('invalid quantity');
                $keyword = self::str($b, 'seo_keyword', 200, true);
                if (!preg_match('/^[a-z0-9]+(?:-[a-z0-9]+)*$/', $keyword)) throw new InvalidArgumentException('invalid seo_keyword');

                $sub = self::str($b, 'image_subfolder', 200, true);
                if (!preg_match('#^catalog/imports/[a-z0-9][a-z0-9_\-/]*$#', $sub) || strpos($sub, '..') !== false || strpos($sub, '//') !== false || substr($sub, -1) === '/') {
                    throw new InvalidArgumentException('image_subfolder must be inside catalog/imports/');
                }

                $descs = isset($b['descriptions']) && is_array($b['descriptions']) ? $b['descriptions'] : array();
                $byLang = array();
                foreach ($descs as $d) {
                    if (!is_array($d) || !isset($d['language_id'])) throw new InvalidArgumentException('bad description entry');
                    $lid = (int)$d['language_id'];
                    $byLang[$lid] = array(
                        'name' => self::str($d, 'name', 255, true),
                        'description' => isset($d['description']) && is_string($d['description']) ? $d['description'] : '',
                        'tag' => self::str($d, 'tag', 1000, false),
                        'meta_title' => self::str($d, 'meta_title', 255, true),
                        'meta_description' => self::str($d, 'meta_description', 255, false),
                        'meta_keyword' => self::str($d, 'meta_keyword', 255, false),
                    );
                    if (strlen($byLang[$lid]['description']) > 65000) throw new InvalidArgumentException('description too long');
                }

                $images = isset($b['images']) && is_array($b['images']) ? $b['images'] : array();
                if (count($images) > self::MAX_IMAGES) throw new InvalidArgumentException('too many images');
                $imgData = array();
                foreach ($images as $im) {
                    $fn = is_array($im) && isset($im['filename']) ? (string)$im['filename'] : '';
                    if (!preg_match('/^[a-z0-9][a-z0-9_-]{0,120}\.jpg$/', $fn)) throw new InvalidArgumentException('invalid image filename');
                    $bin = is_array($im) && isset($im['data_base64']) ? base64_decode((string)$im['data_base64'], true) : false;
                    if ($bin === false || strlen($bin) === 0) throw new InvalidArgumentException('invalid image data');
                    if (strlen($bin) > self::MAX_IMAGE_BYTES) throw new InvalidArgumentException('image too large');
                    $info = @getimagesizefromstring($bin);
                    if (!$info || $info[2] !== IMAGETYPE_JPEG || $info[0] < 50 || $info[1] < 50 || $info[0] > 5000 || $info[1] > 5000) {
                        throw new InvalidArgumentException('image is not a valid JPEG');
                    }
                    $imgData[] = array('filename' => $fn, 'bin' => $bin);
                }
            } catch (InvalidArgumentException $e) {
                $this->fail(422, 'validation', $e->getMessage());
            }

            // ------------------------------------------------ write connection (separate, NOT read-only)
            $this->rw = $this->newPdo();
            $this->rw->exec("SET SESSION sql_mode = 'NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'"); // same as OpenCart's own driver
            $lockName = 'cartflow_create_' . substr(sha1(DB_DATABASE . $this->p), 0, 16);
            $l = $this->rwAll("SELECT GET_LOCK(?, 20) AS l", array($lockName));
            if ((int)$l[0]['l'] !== 1) $this->fail(423, 'locked', 'Another create is in progress, retry.');

            $written = array();
            $committed = false;
            $pid = 0;
            try {
                // reference checks
                $langs = $this->rwAll("SELECT language_id, code FROM `" . $this->p . "language`");
                $langCode = array();
                foreach ($langs as $r) $langCode[(int)$r['language_id']] = $r['code'];
                foreach (array_keys($langCode) as $lid) {
                    if (!isset($byLang[$lid])) $this->fail(422, 'validation', "missing description for language_id $lid");
                }
                foreach (array_keys($byLang) as $lid) {
                    if (!isset($langCode[$lid])) $this->fail(422, 'validation', "unknown language_id $lid");
                }
                if (!$this->idsExist('category', 'category_id', $categoryIds)) $this->fail(422, 'validation', 'unknown category_id');
                $storesOk = array_filter($storeIds, function ($x) { return $x !== 0; });
                if (!$this->idsExist('store', 'store_id', array_values($storesOk))) $this->fail(422, 'validation', 'unknown store_id');
                if ($manufacturerId > 0 && !$this->idsExist('manufacturer', 'manufacturer_id', array($manufacturerId))) $this->fail(422, 'validation', 'unknown manufacturer_id');
                if ($taxClassId > 0 && !$this->idsExist('tax_class', 'tax_class_id', array($taxClassId))) $this->fail(422, 'validation', 'unknown tax_class_id');
                if ($stockStatusId <= 0) $stockStatusId = (int)$this->setting('config_stock_status_id', 0);
                $defaultLang = $this->setting('config_language', '');

                // Note: OpenCart 3 installs its tables as MyISAM, where transactions are NO-OPs.
                // Safety therefore never relies on ROLLBACK: dry_run performs no INSERT at all, and a
                // failure after the first INSERT is undone explicitly by undoNewProduct($pid).
                $this->rw->beginTransaction();

                // 1) the code must NOT exist (exact, trimmed, case-insensitive as MySQL collation).
                //    Parallel CartFlow creates are serialized by GET_LOCK above.
                $dup = $this->rwAll(
                    "SELECT product_id, model, sku FROM `" . $this->p . "product` WHERE model = ? OR sku = ? OR TRIM(model) = ? OR TRIM(sku) = ?",
                    array($model, $model, $model, $model)
                );
                //    …and, with catalog_code, the same catalogue code under ANY invoice prefix ("502-TTG02").
                if ($catalogCode !== '' && count($dup) === 0) {
                    $dup = $this->rwAll(
                        "SELECT product_id, model, sku FROM `" . $this->p . "product`
                         WHERE TRIM(model) = ? OR TRIM(sku) = ?
                            OR (model REGEXP '^[0-9]{1,4}-' AND TRIM(SUBSTRING(model, LOCATE('-', model) + 1)) = ?)
                            OR (sku REGEXP '^[0-9]{1,4}-' AND TRIM(SUBSTRING(sku, LOCATE('-', sku) + 1)) = ?)",
                        array($catalogCode, $catalogCode, $catalogCode, $catalogCode)
                    );
                }
                if (count($dup) > 0) {
                    $this->rw->rollBack();
                    $ids = array();
                    foreach ($dup as $d) $ids[] = (int)$d['product_id'];
                    $this->send(409, array('ok' => false, 'error' => array('code' => 'already_exists', 'message' => 'A product with this model/sku already exists.'), 'product_ids' => $ids));
                }

                // 2) image file names (never overwrite; never reuse a name already referenced in the DB)
                $relDir = $sub . '/';
                $absDir = DIR_IMAGE . $relDir;
                $plan = array();
                $taken = array();
                foreach ($imgData as $i => $im) {
                    $base = substr($im['filename'], 0, -4);
                    for ($n = 1; $n <= 99; $n++) {
                        $fn = $n === 1 ? $base . '.jpg' : $base . '-' . $n . '.jpg';
                        $rel = $relDir . $fn;
                        if (isset($taken[$rel]) || file_exists($absDir . $fn)) continue;
                        $r1 = $this->rwAll("SELECT COUNT(*) AS c FROM `" . $this->p . "product` WHERE image = ?", array($rel));
                        $r2 = $this->rwAll("SELECT COUNT(*) AS c FROM `" . $this->p . "product_image` WHERE image = ?", array($rel));
                        if ((int)$r1[0]['c'] + (int)$r2[0]['c'] > 0) continue;
                        break;
                    }
                    if ($n > 99) throw new RuntimeException('no free image file name');
                    $taken[$rel] = true;
                    $plan[] = array('rel' => $rel, 'abs' => $absDir . $fn, 'bin' => $im['bin']);
                }

                // 3) SEO keywords (unique across seo_url; never reuse an existing keyword)
                $kwPlan = array();
                $kwTaken = array();
                foreach ($storeIds as $sid) {
                    foreach (array_keys($byLang) as $lid) {
                        $base = $langCode[$lid] === $defaultLang ? $keyword : $keyword . '-' . preg_replace('/[^a-z0-9]+/', '-', strtolower($langCode[$lid]));
                        if ($sid !== 0) $base .= '-s' . $sid;
                        $kw = $this->uniqueKeyword($base, $kwTaken);
                        $kwTaken[$kw] = true;
                        $kwPlan[] = array('store_id' => $sid, 'language_id' => $lid, 'keyword' => $kw);
                    }
                }

                // 4) image folder must be creatable/writable (checked before anything is written)
                if (count($plan)) {
                    $probe = rtrim($absDir, '/');
                    while (!is_dir($probe) && strlen($probe) > strlen(DIR_IMAGE)) $probe = dirname($probe);
                    if (!is_writable($probe)) throw new RuntimeException('image folder is not writable');
                }

                if ($dryRun) {
                    $this->rw->rollBack(); // nothing was written
                    $this->rwAll("SELECT RELEASE_LOCK(?) AS r", array($lockName));
                    $eng = $this->rwAll("SELECT ENGINE AS e FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", array($this->p . 'product'));
                    return array(
                        'dry_run' => true,
                        'would_create' => array(
                            'status' => 0,
                            'images' => array_map(function ($p) { return $p['rel']; }, $plan),
                            'seo_keywords' => $kwPlan,
                            'tables_engine' => $eng ? $eng[0]['e'] : null,
                        ),
                    );
                }

                // 5) product row — status is ALWAYS 0
                $now = date('Y-m-d H:i:s');
                $pid = (int)$this->insertRow('product', array(
                    'model' => self::oc($model),
                    'sku' => self::oc($sku),
                    'quantity' => $quantity,
                    'stock_status_id' => $stockStatusId,
                    'image' => count($plan) ? $plan[0]['rel'] : '',
                    'manufacturer_id' => $manufacturerId,
                    'shipping' => 1,
                    'price' => $price,
                    'points' => 0,
                    'tax_class_id' => $taxClassId,
                    'date_available' => date('Y-m-d'),
                    'weight' => 0,
                    'weight_class_id' => (int)$this->setting('config_weight_class_id', 1),
                    'length' => 0,
                    'width' => 0,
                    'height' => 0,
                    'length_class_id' => (int)$this->setting('config_length_class_id', 1),
                    'subtract' => 1,
                    'minimum' => 1,
                    'sort_order' => 0,
                    'status' => 0,
                    'viewed' => 0,
                    'date_added' => $now,
                    'date_modified' => $now,
                ));
                if ($pid <= 0) throw new RuntimeException('no product_id');

                // 6) the new id must be clean (no orphan rows left by old deletions)
                foreach (array('product_description', 'product_to_store', 'product_to_category', 'product_image') as $t) {
                    $r = $this->rwAll("SELECT COUNT(*) AS c FROM `" . $this->p . $t . "` WHERE product_id = ?", array($pid));
                    if ((int)$r[0]['c'] > 0) throw new RuntimeException("orphan rows in $t for new id");
                }
                $r = $this->rwAll("SELECT COUNT(*) AS c FROM `" . $this->p . "seo_url` WHERE `query` = ?", array('product_id=' . $pid));
                if ((int)$r[0]['c'] > 0) throw new RuntimeException('orphan seo_url for new id');
                $this->cleanPid = $pid; // from here on, every row with this product_id is ours

                // 7) children — all keyed by the NEW product_id only
                foreach ($byLang as $lid => $d) {
                    $this->insertRow('product_description', array(
                        'product_id' => $pid,
                        'language_id' => $lid,
                        'name' => self::oc($d['name']),
                        'description' => self::oc($d['description']),
                        'tag' => self::oc($d['tag']),
                        'meta_title' => self::oc($d['meta_title']),
                        'meta_description' => self::oc($d['meta_description']),
                        'meta_keyword' => self::oc($d['meta_keyword']),
                    ));
                }
                foreach ($storeIds as $sid) $this->insertRow('product_to_store', array('product_id' => $pid, 'store_id' => $sid));
                foreach ($categoryIds as $cid) $this->insertRow('product_to_category', array('product_id' => $pid, 'category_id' => $cid));
                for ($i = 1; $i < count($plan); $i++) {
                    $this->insertRow('product_image', array('product_id' => $pid, 'image' => $plan[$i]['rel'], 'sort_order' => $i));
                }
                foreach ($kwPlan as $k) {
                    $this->insertRow('seo_url', array('store_id' => $k['store_id'], 'language_id' => $k['language_id'], 'query' => 'product_id=' . $pid, 'keyword' => $k['keyword']));
                }
                $keywords = $kwPlan;

                // 8) image files — inside image/catalog/imports only, exclusive create (never overwrite)
                if (count($plan)) {
                    if (!is_dir($absDir) && !@mkdir($absDir, 0755, true)) throw new RuntimeException('cannot create image folder');
                    $realBase = realpath(DIR_IMAGE . 'catalog/imports');
                    $realDir = realpath($absDir);
                    if ($realBase === false || $realDir === false || strpos($realDir . '/', $realBase . '/') !== 0) throw new RuntimeException('image folder outside catalog/imports');
                    foreach ($plan as $p) {
                        $fh = @fopen($p['abs'], 'xb');
                        if ($fh === false) throw new RuntimeException('cannot create image file');
                        $written[] = $p['abs'];
                        $ok = fwrite($fh, $p['bin']) === strlen($p['bin']);
                        fclose($fh);
                        if (!$ok) throw new RuntimeException('image write failed');
                        @chmod($p['abs'], 0644);
                    }
                }

                $this->rw->commit();
                $committed = true;
            } catch (CartflowBridgeHalt $h) {
                $this->abortCreate($pid, $committed, $written, $lockName);
                throw $h;
            } catch (Throwable $e) {
                $undone = $this->abortCreate($pid, $committed, $written, $lockName);
                error_log('[cartflow-bridge] create-product: ' . $e->getMessage());
                $this->fail(500, 'create_failed', 'Create failed' . ($undone ? ' and was fully undone' : '') . ': ' . $e->getMessage());
            }
            $this->rwAll("SELECT RELEASE_LOCK(?) AS r", array($lockName));

            if ($this->cache) {
                try {
                    $this->cache->delete('product');
                } catch (Exception $e) {
                }
            }

            return array(
                'dry_run' => false,
                'product_id' => $pid,
                'model' => $model,
                'status' => 0,
                'images' => array_map(function ($p) { return $p['rel']; }, $plan),
                'seo_keywords' => $keywords,
            );
        }
    }
}

/**
 * OpenCart route: extension/cartflow_bridge/api  →  class ControllerExtensionCartflowbridgeApi
 * Only index() is public, so no other method can be invoked through a route.
 */
class ControllerExtensionCartflowBridgeApi extends Controller
{
    public function index()
    {
        $runtime = new CartflowBridgeRuntime($this->response, $this->cache);
        $runtime->run();
    }
}
