# Decisions made on the owner's behalf (12 Dec 2026)
The owner (CHIDEX) asked Claude to choose the answers. These are the defaults used; any of them can be changed later.

1. Database design (docs/DB_DESIGN.md): approved as written.
2. Hosting: Render's paid PostgreSQL, because the API already lives on Render (one dashboard, one bill, automatic backups). Never the free one (deleted after 30 days). Price to be confirmed on Render's pricing page before upgrading.
3. Free vs paid modules: Free plan = 1 module of the organisation's choice, 3 team members, 200 records, no charts/export. Paid plans unlock more modules, more people, charts and export (as in src/plans.js). Prices stay as the placeholder naira values until the owner edits them.
4. One organisation per user: kept.
5. Firebase sign-in: kept for now.
6. Custom database builder: later, as a paid feature.

## Change of direction (19 Dec 2026)
The owner decided to **stay on Firebase for the whole project** and not move to PostgreSQL. This overrides items 1, 2 and 4 above and the "PostgreSQL as the intended database" line of the Master Development Specification. The PostgreSQL design, migration tool and store were removed from the repo (archived separately). Consequences to keep in mind:
- Organization isolation relies on the server (org taken from the signed-in user) plus Firestore rules (clients get no direct access). There is no database-level second lock.
- Lists stay capped (200), report sums sample the newest 500, and links between records store names, not ids. These are the known limits from earlier phases; they are handled in app code, not by the database.
- Some spec items (real foreign keys, SQL reporting over full data, point-in-time restore) need Firestore-based alternatives: scheduled Firestore exports for backups, and counter documents for fast totals.

## Phase 4 notes
- Search is a bounded scan (newest 2,000) because Firestore has no substring search; each search reads up to 2,000 documents. A real search index (e.g. a hosted search service) is a later option if it becomes slow or costly.
- Links keep the name AND the id. Old records get their id the next time they are edited or when a parent is renamed with a unique name; there is no bulk "repair links" job yet.
