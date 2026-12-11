# CartFlow — γέφυρα OpenCart 3.0.3.6 (v2.8)

Δύο εκδόσεις του ίδιου αρχείου, ανάλογα με το πώς φτιάχνεις το zip:
- **read-only** (προεπιλογή): μόνο `SELECT`.
- **`--allow-create`**: επιπλέον το `create-product`, που **μόνο προσθέτει νέα προϊόντα** (πάντα `status = 0`), το `create-manufacturer`, που **μόνο προσθέτει νέο κατασκευαστή** (προαιρετικά με λογότυπο), και το `set-manufacturer-image`, που αλλάζει **μόνο το λογότυπο** υπάρχοντος κατασκευαστή (εγκεκριμένη εξαίρεση).
- **`--allow-activate`**: επιπλέον το `set-status`, που **ενεργοποιεί** (ή απενεργοποιεί για αναίρεση) προϊόντα που δημιούργησε το CartFlow — αλλάζει μόνο τη στήλη `status`.
- **`--allow-stock`**: επιπλέον το `set-quantity`, που αλλάζει **μόνο την ποσότητα** προϊόντων που δημιούργησε το CartFlow, και μόνο αν η τρέχουσα ποσότητα είναι η αναμενόμενη.
- **`--allow-price-update`**: επιπλέον το `update-price`, που αλλάζει **μόνο την τιμή** ενός υπάρχοντος προϊόντος, μετά από επιβεβαίωση στην εφαρμογή, και (από v2.8) το `set-price-tax`, που διορθώνει **τιμή + φορολογική κλάση** προϊόντων που δημιούργησε το CartFlow.

Από την v2.2 το `check-skus` δέχεται `prefix_match: true`: βρίσκει τον κωδικό καταλόγου και με αριθμητικό πρόθεμα τιμολογίου (`TTG02` → `501-TTG02`) και επιστρέφει ποιο πρόθεμα χρησιμοποιεί κάθε οικογένεια κωδικών (`prefix_hints`, π.χ. TTG → 501). Το `create-product` με `catalog_code` αρνείται (409) αν ο ίδιος κωδικός καταλόγου υπάρχει με **οποιοδήποτε** πρόθεμα, και δέχεται model μόνο της μορφής `κωδικός` ή `πρόθεμα-κωδικός`.

Από την v2.1 το `check-skus` επιστρέφει και την τιμή (χωρίς ΦΠΑ), τη φορολογική κλάση και την ενεργή προσφορά (`product_special` της προεπιλεγμένης ομάδας πελατών), για τη σύγκριση τιμών καταλόγου ↔ e-shop.

Εγκαθίσταται **από το διαχειριστικό** (Extensions → Installer). Δεν χρειάζεται FTP ή πρόσβαση σε αρχεία.

## Τι ακριβώς μπαίνει στο κατάστημα
Το `cartflow-bridge.ocmod.zip` περιέχει **ένα μόνο αρχείο**:
```
upload/catalog/controller/extension/cartflow_bridge/api.php
```
- **Δεν υπάρχει `install.xml`**, άρα δεν δημιουργείται OCMOD modification και **κανένα υπάρχον αρχείο του OpenCart δεν αλλάζει**. Δεν χρειάζεται «Refresh» στις Modifications.
- Ο φάκελος `cartflow_bridge` είναι νέος και μοναδικός, οπότε δεν μπορεί να πέσει πάνω σε αρχείο άλλου extension.
- Δεν προσθέτει πίνακες, ρυθμίσεις, events, δικαιώματα ή μενού στο admin.

## Τι κάνει όταν καλείται
URL: `https://to-eshop.gr/index.php?route=extension/cartflow_bridge/api&action=...`

1. Ελέγχει HTTPS, προαιρετικά IP, και **Bearer token** (συγκρίνει SHA-256, χωρίς να υπάρχει το token στον server). Χωρίς σωστό token απαντά 401 **πριν ανοίξει οποιαδήποτε σύνδεση στη βάση**.
2. Ανοίγει **δική του** σύνδεση MySQL (με τα στοιχεία του `config.php`), τη γυρίζει σε `READ ONLY` και τρέχει μόνο `SELECT`. Η σύνδεση του OpenCart δεν πειράζεται.
3. Επιστρέφει JSON και κλείνει τη σύνδεση.

Το μόνο που γράφει στη βάση το ίδιο το OpenCart σε κάθε αίτημα (όπως για κάθε επισκέπτη) είναι μια εγγραφή στον πίνακα `oc_session`. Αυτό γίνεται από το OpenCart, όχι από τη γέφυρα, και καθαρίζεται από το OpenCart όπως όλες οι sessions.

## create-product (μόνο με `--allow-create`)
- Γράφει **μόνο νέες γραμμές** σε: `product`, `product_description`, `product_to_store`, `product_to_category`, `product_image`, `seo_url`. Καμία εντολή `UPDATE` στο αρχείο.
- Πριν γράψει, ελέγχει ότι το `model`/`sku` **δεν υπάρχει** (και ότι `sku = model`). Αν υπάρχει → `409 already_exists`, δεν γράφεται τίποτα. Ταυτόχρονα αιτήματα σειριοποιούνται με `GET_LOCK`.
- `status` = **0 πάντα** (το αίτημα δεν μπορεί να το αλλάξει).
- Εικόνες: μόνο έγκυρα JPEG, μόνο κάτω από `image/catalog/imports/<υποφάκελος>/`, ποτέ αντικατάσταση υπάρχοντος αρχείου (παίρνει `-2`, `-3`…).
- Τα κείμενα αποθηκεύονται όπως τα αποθηκεύει και το admin του OpenCart (HTML-escaped).
- **MyISAM:** το OpenCart 3 δημιουργεί τους πίνακες ως MyISAM, όπου το `ROLLBACK` δεν κάνει τίποτα. Γι' αυτό:
  - το **dry-run δεν κάνει κανένα INSERT** — μόνο ελέγχους (κωδικός, κατηγορίες, κατασκευαστής, ονόματα αρχείων, SEO keywords, δικαιώματα φακέλου),
  - αν ένα αίτημα αποτύχει **αφού** έγραψε το νέο του προϊόν, σβήνει **μόνο τις γραμμές αυτού του νέου product_id** και τα αρχεία που μόλις έγραψε. Το ίδιο κάνει και το `create-manufacturer` για τον δικό του νέο κατασκευαστή. Αυτές είναι οι μόνες εντολές `DELETE` στο αρχείο.
- Δοκιμασμένο σε καθαρό OpenCart 3.0.3.6 (Docker): dry-run και 13 λανθασμένα/κακόβουλα αιτήματα → 0 αλλαγές· δημιουργία → μόνο νέες γραμμές, τα υπάρχοντα προϊόντα ίδια byte-προς-byte· 3 ταυτόχρονα αιτήματα για τον ίδιο κωδικό → 1 προϊόν· τεχνητή αποτυχία στη μέση → πλήρης αναίρεση· το admin ανοίγει το νέο προϊόν κανονικά (thumbnails, «Disabled»).

## create-manufacturer (μόνο με `--allow-create`, από v2.3)
- POST `{ "name": "MTX", "store_ids": [0], "dry_run": false }` → νέα γραμμή στο `manufacturer` (name, sort_order 0, χωρίς εικόνα), `manufacturer_to_store` και SEO keyword στο `seo_url` (μόνο αν το όνομα έχει λατινικά/αριθμούς, π.χ. `mtx`, πάντα μοναδικό).
- Αρνείται (409 `already_exists` + `manufacturer_id`) αν υπάρχει ήδη κατασκευαστής με το ίδιο όνομα, αγνοώντας κεφαλαία/πεζά, τόνους, σημεία στίξης και ελληνικά/λατινικά γράμματα που μοιάζουν («ΜΤΧ» = «MTX» = «M.T.X.»). Ο έλεγχος γίνεται μέσα στο ίδιο lock με το `create-product`.
- Δεν αλλάζει ποτέ υπάρχοντα κατασκευαστή. Με `dry_run: true` κάνει μόνο τους ελέγχους.
- Από v2.4 δέχεται και `image: { data_base64 }` (PNG/JPEG, ≤ 2 MB, 16–3000 px): γράφεται ως **νέο** αρχείο στο `image/catalog/imports/manufacturers/` (ποτέ overwrite).
- ⚠ Νέο στη v2.3/2.4: πέρασε έλεγχο σύνταξης PHP και δοκιμή των συναρτήσεων εικόνας, αλλά **δεν** έχει ακόμα δοκιμαστεί σε OpenCart όπως το `create-product`.

## set-manufacturer-image (μόνο με `--allow-create`, από v2.4)
- Η μόνη αλλαγή που επιτρέπεται σε **υπάρχοντα** κατασκευαστή: η στήλη `image`. Ένα `UPDATE … SET image` με συνθήκη `manufacturer_id` **και** τρέχουσα εικόνα = `expected_image` (αν άλλαξε στο μεταξύ → 409 `image_changed`, δεν γράφεται τίποτα)· το όνομα πρέπει να ταιριάζει.
- Νέο λογότυπο: `image: { data_base64 }` → νέο αρχείο στο `image/catalog/imports/manufacturers/`. Το **παλιό αρχείο δεν σβήνεται ποτέ**.
- Αναίρεση: `restore_image` = η προηγούμενη τιμή (κενό ή υπάρχον αρχείο κάτω από `image/catalog/`).

## update-price (μόνο με `--allow-price-update`)
- Η **μόνη** εντολή `UPDATE` του αρχείου: αλλάζει τη στήλη `price` (και το `date_modified`) **ενός** προϊόντος, που ταυτοποιείται με `product_id` **και** `model`.
- Γίνεται μόνο αν η τρέχουσα τιμή είναι ακόμα αυτή που είδες (`expected_price`)· αλλιώς `409 price_changed` και δεν αλλάζει τίποτα. Μία ατομική εντολή με αυτόν τον όρο.
- Δεν αγγίζει προσφορές, εκπτώσεις, ποσότητες, κείμενα ή οτιδήποτε άλλο. Καθαρίζει το cache προϊόντων ώστε η νέα τιμή να φαίνεται αμέσως.
- Αναίρεση = ίδια κλήση με την παλιά τιμή (η εφαρμογή κρατάει ιστορικό με κουμπί «Αναίρεση»). Το `date_modified` μένει στη στιγμή της αλλαγής.
- Δοκιμασμένο σε Docker: 12 λανθασμένα/κακόβουλα αιτήματα + dry-run → 0 αλλαγές· πραγματική αλλαγή → άλλαξε μόνο το `price`/`date_modified` του συγκεκριμένου προϊόντος (όλα τα άλλα προϊόντα και πίνακες ίδια)· αναίρεση με παλιά αναμενόμενη τιμή → απορρίφθηκε· σωστή αναίρεση → επαναφορά· χωρίς το flag → `403 price_update_disabled`.

## set-status (μόνο με `--allow-activate`, από v2.6)

Σώμα `{product_id, model, from, to, dry_run}` με `from`/`to` 0 ή 1. Ελέγχει ότι το `model` ταιριάζει και ότι η τρέχουσα κατάσταση είναι `from` (αλλιώς 409 `status_changed` με `current_status`). Εκτελεί μόνο
`UPDATE product SET status=?, date_modified=NOW() WHERE product_id=? AND model=? AND status=? LIMIT 1` και καθαρίζει την cache προϊόντων. Το CartFlow το καλεί **μόνο** για προϊόντα που έχει δημιουργήσει το ίδιο, με επιβεβαίωση και αναίρεση.

## set-quantity (μόνο με `--allow-stock`, από v2.7)

Σώμα `{product_id, model, from, to, dry_run}` (ακέραιοι, `to` 0–100000). Ελέγχει ότι το `model` ταιριάζει και ότι η τρέχουσα ποσότητα είναι `from` — αλλιώς 409 `quantity_changed` με `current_quantity` (π.χ. έγινε πώληση στο μεταξύ). Εκτελεί μόνο
`UPDATE product SET quantity=?, date_modified=NOW() WHERE product_id=? AND model=? AND quantity=? LIMIT 1`. Το CartFlow το καλεί **μόνο** για προϊόντα που έχει δημιουργήσει το ίδιο, με επιβεβαίωση και αναίρεση.

## set-price-tax (μόνο με `--allow-price-update`, από v2.8)

Σώμα `{product_id, model, from_price, from_tax_class_id, to_price, to_tax_class_id, dry_run}`. Ελέγχει ότι το `model` ταιριάζει και ότι τιμή **και** κλάση είναι ακόμα `from_*` — αλλιώς 409 `price_tax_changed` με `current_price` / `current_tax_class_id`. Εκτελεί μόνο
`UPDATE product SET price=?, tax_class_id=?, date_modified=NOW() WHERE product_id=? AND model=? AND tax_class_id=? AND ABS(price-?)<=0.00005 LIMIT 1`. Το CartFlow το καλεί **μόνο** για προϊόντα που έχει δημιουργήσει το ίδιο και στάλθηκαν κατά λάθος με φορολογική κλάση (τιμή χωρίς ΦΠΑ → τελική τιμή, χωρίς κλάση), με επιβεβαίωση και αναίρεση.

## Εγκατάσταση
1. Στον υπολογιστή σου:
   ```bash
   npm run bridge:package -- --shop https://to-eshop.gr                  # μόνο ανάγνωση
   npm run bridge:package -- --shop https://to-eshop.gr --allow-create   # + δημιουργία νέων
   npm run bridge:package -- --shop https://to-eshop.gr --allow-create --allow-price-update   # + αλλαγή τιμών
   ```
   Φτιάχνει `dist/cartflow-bridge.ocmod.zip` και γράφει token + URL στο `.env.local`.
   Προαιρετικά `--allow-ip <η δημόσια IP σου>` για να δέχεται αιτήματα μόνο από εσένα.
2. Admin → **Extensions → Installer** → Upload → `cartflow-bridge.ocmod.zip`. Η πρόοδος πρέπει να φτάσει στο 100% χωρίς σφάλμα.
3. Στο CartFlow: **Σύνδεση OpenCart → Δοκιμή σύνδεσης**.

Αλλαγή token ή αναβάθμιση (π.χ. από v1 σε v2 με `--allow-create`): ξανατρέχεις το βήμα 1, κάνεις **Uninstall** το παλιό από το ιστορικό του Installer και **μετά** ανεβάζεις το νέο zip. Μετά κάνε restart το `npm run dev` (νέο token στο `.env.local`).

## Αφαίρεση
Admin → Extensions → Installer → στο ιστορικό, **Uninstall** στη γραμμή του `cartflow-bridge.ocmod.zip`. Το αρχείο και ο φάκελος σβήνονται.

## Endpoints (`&action=...`)
| action | Μέθοδος | Επιστρέφει |
|---|---|---|
| `ping` | GET | OpenCart/PHP/MySQL έκδοση, αν η σύνδεση είναι READ ONLY, πλήθος προϊόντων, αν επιτρέπεται δημιουργία |
| `categories` | GET | `category_id`, `language_id`, `name`, πλήρες `path`, `status`, `store_ids` |
| `manufacturers` | GET | `manufacturer_id`, `name` |
| `tax-classes` | GET | Φορολογικές κλάσεις + συντελεστές |
| `stock-statuses` / `languages` / `stores` | GET | αντίστοιχες λίστες |
| `reference` | GET | όλα τα παραπάνω μαζί |
| `check-skus` | POST `{"codes":[...]}` | ανά κωδικό: `exists` + αντιστοιχίες σε `model`/`sku` |
| `create-product` | POST (μόνο `--allow-create`) | νέο `product_id`, αρχεία εικόνων, SEO keywords · με `dry_run:true` μόνο έλεγχοι |
| `create-manufacturer` | POST (μόνο `--allow-create`) | νέο `manufacturer_id` (+ λογότυπο) · 409 + υπάρχον `manufacturer_id` αν υπάρχει ήδη |
| `set-manufacturer-image` | POST (μόνο `--allow-create`) | αλλάζει μόνο το λογότυπο ενός κατασκευαστή, υπό συνθήκη · `old_image`/`new_image` για αναίρεση |
| `set-quantity` | POST (μόνο `--allow-stock`) | `{product_id, model, from, to}` → αλλάζει μόνο την `quantity` · με `dry_run:true` μόνο έλεγχοι |
| `set-status` | POST (μόνο `--allow-activate`) | `{product_id, model, from, to}` → αλλάζει μόνο το `status` · με `dry_run:true` μόνο έλεγχοι |
| `set-price-tax` | POST (μόνο `--allow-price-update`) | `{product_id, model, from_price, from_tax_class_id, to_price, to_tax_class_id}` → αλλάζει μόνο `price` + `tax_class_id` · με `dry_run:true` μόνο έλεγχοι |
| `update-price` | POST (μόνο `--allow-price-update`) | `{product_id, model, expected_price, new_price}` → παλιά/νέα τιμή · με `dry_run:true` μόνο έλεγχοι |

## Γνωστές συμπεριφορές
- **Maintenance mode** ενεργό → το OpenCart απαντά 503 αντί για τη γέφυρα. Η εφαρμογή θα δείξει σφάλμα· τίποτα δεν χαλάει.
- **Ο server κόβει το `Authorization` header** (μερικά shared hosting) → 401. Η εφαρμογή στέλνει ήδη και `X-CartFlow-Token`, που η γέφυρα δέχεται ως εναλλακτικό.

## product-codes (μόνο ανάγνωση, από v2.5)

`GET ?action=product-codes&after=<product_id>&limit=5000` → `{ products: [{ product_id, model, sku, status }], next_after }`.
Μόνο κωδικοί και κατάσταση: χωρίς ονόματα, τιμές, πελάτες ή παραγγελίες. Το CartFlow κρατά τοπικά τη λίστα
(ανανεώνεται με το «Ανανέωση» στη Σύνδεση OpenCart) για την πρόχειρη ένδειξη «μάλλον υπάρχει» όταν δουλεύεις χωρίς
σύνδεση. Δεν αποφασίζει τίποτα: ο οριστικός έλεγχος γίνεται πάντα στη γέφυρα λίγο πριν τη δημιουργία.
