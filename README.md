# CartFlow — OpenCart Quick-Add Workbench

Τοπική/ιδιωτική εφαρμογή (Next.js 16 App Router + TypeScript + Tailwind) για ταχεία και ασφαλή
καταχώρηση **νέων** προϊόντων σε OpenCart 3.0.3.6.

## Κατάσταση
| Φάση | Περιεχόμενο | Κατάσταση |
|---|---|---|
| 0 | Project & δομή | ✅ |
| 1 | Read-only PHP bridge, σελίδα σύνδεσης, προφίλ προμηθευτών | ✅ |
| 2 | PDF parser & ουρά | ✅ προς έλεγχο |
| 3 | Αναζήτηση προμηθευτή & image pipeline | ✅ προς έλεγχο |
| 4 | AI κείμενα & δημιουργία προϊόντων (`status = 0`) | ✅ προς έλεγχο |
| 5 | Ανάγνωση τιμοκαταλόγου σε πίνακες, κωδικοί με πρόθεμα τιμολογίου (501-TTG02), αυτόματη ανάγνωση καταλόγου, σύγκριση τιμών (κανόνας ανά προμηθευτή), αλλαγή τιμής με επιβεβαίωση & αναίρεση | ✅ προς έλεγχο |

## Εκκίνηση
```bash
npm install

npm run bridge:package -- --shop https://to-eshop.gr   # φτιάχνει dist/cartflow-bridge.ocmod.zip + .env.local
npm run dev                     # http://127.0.0.1:3000 (μόνο localhost)
```
Οδηγίες εγκατάστασης της γέφυρας: [opencart-bridge/README.md](opencart-bridge/README.md).

## Δομή
```
opencart-bridge/template/api.php   PHP γέφυρα (πρότυπο)
scripts/bridge-package.mjs         Φτιάχνει το .ocmod.zip για Extensions → Installer
src/proxy.ts                       Απορρίπτει αιτήματα με Host ≠ localhost
src/app/actions/                   Server Actions (το token μένει στον server)
src/app/{settings,suppliers}/      Σελίδες
src/components/                    UI
src/lib/env.ts                     Ανάγνωση/έλεγχος env (server-only)
src/lib/db/                        SQLite (node:sqlite) — data/cartflow.db
src/lib/opencart/                  Client γέφυρας, σχήματα zod, cache δεδομένων αναφοράς
src/lib/suppliers/                 Σχήμα προφίλ, μηχανή κανόνων αναζήτησης, seed Tobaki
src/lib/pdf/                       Εξαγωγή κειμένου (unpdf) + εντοπισμός κωδικών/τίτλων
src/lib/scans/                     Σαρώσεις, ουρά, έλεγχος στο OpenCart
src/app/api/pdf-upload/            Ανέβασμα PDF με streaming (εκτός proxy, ίδιος έλεγχος localhost)
src/lib/net/safe-fetch.ts          Fetch για εξωτερικά URL με προστασία SSRF (μόνο δημόσιες IP, 80/443, όρια)
src/lib/suppliers/scrape.ts        Αναζήτηση & σελίδα προϊόντος προμηθευτή (αυτόματα ή με CSS selectors)
src/lib/images/                    sharp pipeline (λευκό φόντο, 1000×1000 JPEG) + τοπική αποθήκευση data/images
src/lib/ai/                        Claude (Anthropic API): ελληνικά κείμενα/SEO/κατηγορία + HTML sanitizer
src/lib/work/                      Πάγκος ανά προϊόν: πεδία, προεπισκόπηση, αποστολή
src/lib/pdf/detect-table.ts        Ανάγνωση τιμοκαταλόγου ανά γραμμή (ΚΩΔΙΚΟΣ | ΜΟΝΤΕΛΟ | ΧΟΝΔΡ. | ΛΙΑΝ.)
src/lib/pricing.ts                 Κανόνας τιμής προμηθευτή (τύπος τιμής, κέρδος %, ΦΠΑ, στρογγυλοποίηση)
src/lib/scans/results.ts           Πίνακας αποτελεσμάτων: τιμή PDF → τελική, τιμή/προσφορά e-shop, διαφορά
src/lib/prices/service.ts          Αλλαγές τιμών υπαρχόντων: εφαρμογή, καταγραφή, αναίρεση
src/app/work/                      Ουρά εργασίας & πάγκος (/work, /work/[itemId])
src/app/api/image-upload/          Επικόλληση/ανέβασμα εικόνας (εκτός proxy, ίδιοι έλεγχοι)
```

## Ασφάλεια (σύνοψη)
- Token/URL μόνο σε `.env.local` χωρίς `NEXT_PUBLIC_` → δεν φτάνουν ποτέ στον browser (`server-only` imports).
- Στον server αποθηκεύεται μόνο το SHA-256 του token.
- Οι αναγνώσεις της γέφυρας γίνονται μόνο με `SELECT`, σε δική της σύνδεση MySQL σε λειτουργία `READ ONLY`.
- Η δημιουργία (μόνο αν το zip φτιάχτηκε με `--allow-create`) είναι INSERT-only, μόνο για κωδικούς που δεν υπάρχουν, πάντα `status = 0` — λεπτομέρειες στο [opencart-bridge/README.md](opencart-bridge/README.md).
- Η αλλαγή τιμής υπαρχόντων (μόνο αν το zip φτιάχτηκε με `--allow-price-update`) αλλάζει μόνο τη στήλη `price`, ένα προϊόν τη φορά, μόνο μετά από οθόνη επιβεβαίωσης και μόνο αν η τιμή στο e-shop δεν άλλαξε στο μεταξύ· κάθε αλλαγή καταγράφεται τοπικά και αναιρείται.
- Πριν από κάθε αποστολή η εφαρμογή ξαναελέγχει τον κωδικό στο OpenCart· ένα προϊόν που στάλθηκε κλειδώνει τοπικά.
- Κατασκευαστές: νέοι μόνο με INSERT (έλεγχος διπλού ονόματος)· σε υπάρχοντες αλλάζει **μόνο το λογότυπο**, με επιβεβαίωση, εμφάνιση παλιού/νέου, καταγραφή και αναίρεση (σελίδα «Κατασκευαστές»). Το παλιό αρχείο δεν σβήνεται.
- `ANTHROPIC_API_KEY` μόνο στον server. Το HTML της περιγραφής καθαρίζεται με whitelist πριν σταλεί.
- Το site του προμηθευτή διαβάζεται μόνο με GET, μέσω fetch που απορρίπτει ιδιωτικές/τοπικές διευθύνσεις.
- Σύνδεση λογαριασμού πελάτη σε site προμηθευτή (προαιρετικά): στοιχεία μόνο στο `.env.local` (`CARTFLOW_SUPPLIER_<SLUG>_USER/_PASS`), ποτέ στη βάση ή στον browser· τα cookies μένουν στη μνήμη του server και στέλνονται μόνο στο ίδιο site. Το μόνο POST προς τον προμηθευτή είναι η φόρμα σύνδεσης.
- Fetch προς τη γέφυρα με `redirect: "error"` και υποχρεωτικό HTTPS.
