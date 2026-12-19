// One-off: fills `rarity` for owned cards added before it was stored, from the TCGdex catalog.
// Usage: node scripts/backfill-rarity.mjs <path-to-database>   (safe to re-run; only touches NULLs)
import { DatabaseSync } from 'node:sqlite';

const API = 'https://api.tcgdex.net/v2';
const path = process.argv[2];
if (!path) {
  console.error('usage: node scripts/backfill-rarity.mjs <path-to-database>');
  process.exit(1);
}
const db = new DatabaseSync(path);
const rows = db
  .prepare('select distinct card_id, language from owned_cards where rarity is null')
  .all();
const update = db.prepare('update owned_cards set rarity = ? where card_id = ? and rarity is null');
let filled = 0;
for (const { card_id, language } of rows) {
  // Same rule as the app: the card's own language, falling back to English.
  for (const lang of [language, 'en']) {
    const res = await fetch(`${API}/${lang}/cards/${encodeURIComponent(card_id)}`).catch(
      () => null,
    );
    if (!res?.ok) continue;
    const { rarity } = await res.json();
    if (rarity) {
      update.run(rarity, card_id);
      filled++;
    }
    break;
  }
}
console.log(`${filled} of ${rows.length} cards filled`);
