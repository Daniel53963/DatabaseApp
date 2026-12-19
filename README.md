# Datrix

Datrix is a multi-tenant platform where independent organizations (schools, hospitals, shops, companies, hotels, churches, NGOs and others) register, receive an isolated workspace, manage their own users, roles and permissions, and switch on the modules they need.

This repository holds everything: the secure API (`src/`), the phone-first web app (`web/`), and the Android wrapper (`mobile/`). One Render service serves the API and the app together.

## What is built and tested

| Area | What it does |
|---|---|
| Organization registration | Any signed-in user can create an organization and becomes its first administrator |
| One account, one organization | Enforced in the database inside a transaction |
| Roles & permissions | 4 built-in roles + organization-created custom roles; 11 central permissions |
| Members | Invite, change role, deactivate/reactivate; deactivated users lose access on their next request |
| Modules | Catalog of 8 modules; each organization switches on only what it needs |
| Audit log | Every change is recorded with who did it and when, in the same transaction as the change |
| Module records | All 8 modules store real records (33 record types, e.g. students, lecturers, courses, results, patients, bills, products, customers, bookings, grants, leave requests). One definition in `src/moduleSchemas.js` drives server validation and the app's forms. Create, search, edit, delete; audit entries never contain record contents |
| Linked records | 19 fields are pick-lists of another record type in the same module (a student's department and class, a result's student and course, an appointment's doctor, a sale's product and customer, and so on). The server refuses a value that does not match an existing record in the same organization, so typos cannot create stray chart slices. `GET /records/:module/:type/options` feeds the lists |
| Reports and dashboard | Home shows an At a glance summary; the Reports screen shows totals, sums and charts (donut and bar, drawn as SVG) per module, e.g. students by department, attendance by status. Charts use the newest 500 records per type; totals count everything. Results are saved for 60 seconds per organization and cleared on any record change |
| Phone and laptop layout | Bottom tabs on phones; sidebar, wider pages and centred dialogs from 900px wide |
| Phone web app | Sign up / sign in, create organization, home folders, members, modules, records, roles, activity log |
| Platform console | Datrix staff can see organization names and status and suspend or reactivate an organization |
| Platform admins | Stored in a separate collection with their own roles; can list and suspend organizations but cannot see members or records |

**Test status:** 90 automated API tests pass (`npm test`), plus two browser tests: `node e2e/run.js` (phone size, the whole app against the real API) and `node e2e/desktop.js` (laptop and phone layouts with seeded data and charts). Tests use an in-memory database and a mocked Firebase sign-in, so they prove our logic. The real-Firebase path has been exercised by hand (sign-up, organization creation) but not by automated tests.

## Security design

1. **The organization is never taken from the request.** It is looked up from our database using the verified user id. Headers, query strings and bodies that name an organization are ignored or rejected.
2. **Every organization-owned document lives under `organizations/{orgId}/...`**, and every lookup is scoped to the caller's organization, so another tenant's ids simply return "not found".
3. **Firestore rules deny all direct client access.** Apps talk only to this API (which uses the Admin SDK). A leaked Firebase web config cannot expose data.
4. **No privilege escalation.** You cannot create or assign a role holding permissions you lack, cannot manage someone whose role holds permissions you lack, and cannot change your own role. The last active administrator cannot be removed.
   - Consequence: a delegated role (e.g. "HR") can only manage members whose roles are covered by its own permissions. Give delegated roles the read permissions they need.
5. **Strict input validation** (zod, unknown fields rejected), 10 KB body limit, security headers (helmet), CORS allow-list, rate limits (global and on registration), generic 500 messages with no stack traces.
6. **Sign-in tokens are verified by Firebase**, including revocation checks, so deactivating a member also ends their sessions.
7. **Secrets** live only in environment variables. `.gitignore` blocks `.env` and service-account files.

## Run the tests

```
npm install
npm test
```

## Set up Firebase (you do this once)

1. Go to the Firebase console and create a project named Datrix.
2. **Build > Authentication > Get started**, then enable **Email/Password**.
3. **Build > Firestore Database > Create database** (production mode). Pick a region close to your users (for Nigeria, a European region such as `europe-west1` is usually the nearest).
4. **Firestore > Rules tab:** paste the contents of `firestore.rules` and **Publish**.
5. **Project settings > Service accounts > Generate new private key.** This downloads a JSON file. It is a master key: never commit it, never send it in chat or email. You will paste it only into your host's secret settings.

## Run locally (optional)

Copy `.env.example` to `.env`, fill in `FIREBASE_SERVICE_ACCOUNT_JSON`, then `npm start` and open `http://localhost:3000/api/v1/health`.

## Create the first platform admin

Platform staff are not created through the API. After you sign up once through the app, add yourself in the Firebase console: **Firestore > Start collection** `platformAdmins`, document id = your Firebase user UID (Authentication tab), field `role` = `super_admin` (also allowed: `support_admin`, `billing_admin`).

## Deploy the API

Firebase Hosting only serves static files, so the API needs a Node host. Options:
- **Render / Railway:** connect the GitHub repo, build command `npm install`, start command `npm start`, add the environment variables from `.env.example` in the dashboard.
- **Google Cloud Run / Cloud Functions:** credentials are automatic, but billing must be enabled.

Always serve over HTTPS (all of the above do this for you).

## API summary (`/api/v1`)

| Method & path | Needs |
|---|---|
| `GET /health` | nothing |
| `GET /me` | sign-in |
| `POST /organizations` | sign-in, not already in an organization |
| `GET/PATCH /organization` | `organization.read` / `organization.manage` |
| `GET/POST /members`, `PATCH /members/:uid` | `members.read` / `members.manage` |
| `GET/POST /roles`, `PATCH/DELETE /roles/:id` | `roles.read` / `roles.manage` |
| `GET /modules`, `PUT /modules/:id` | `modules.read` / `modules.manage` |
| `GET /records/:module/:type/options` | `records.read` |
| `GET/POST /records/:module/:type`, `PATCH/DELETE /records/:module/:type/:id` | `records.read` / `records.write`, module switched on |
| `GET /reports/overview` | `records.read` |
| `GET /audit-logs` | `audit.read` |
| `GET /platform/organizations`, `PATCH /platform/organizations/:id` | platform admin (suspend: super or support admin) |

Send `Authorization: Bearer <Firebase ID token>` on every request except `/health`.
Errors always look like `{ "error": { "code", "message", "details" } }`.

## Known limits (be honest before going live)

- Invite emails are sent by Firebase itself (free, plain template, sender noreply@<project>.firebaseapp.com), so they can land in spam. The one-time backup link is still shown to the inviter. Customize the wording in Firebase > Authentication > Templates > Password reset. Branded emails from your own domain would need a mail service later.

- Firestore and Firebase Auth adapters have no automated test against the Firebase emulator. The Firestore rules (deny-all) have not been run in the emulator.
- Records: lists show the newest 200 per record type (search covers those 200). There is no per-organization record quota; the global rate limit (600 requests per 15 minutes per address) is the only brake. Add a quota before opening registration to the public.
- Records are simple lists. There are no links between record types (they are linked by name: if you rename a department, records saved earlier keep the old name; deleting a department does not clear it from students; pick-lists show up to 500 names), no printable or exportable reports yet, no file uploads, no offline mode, and no automatic grading or GPA.
- The Android app loads your live server address, so it needs internet and updates automatically when you redeploy. Apple may reject app-store submissions that are only a website wrapper; if that matters, switch to bundling the pages inside the app (needs a CORS and content-policy change).
- The Android build (`.github/workflows/android.yml`) generates the project correctly in tests, but the final Gradle build has not been run by us. The first run may need a small fix.
- iOS needs a Mac or a cloud Mac build service, an Apple developer account, and `@capacitor/ios`. Not set up.
- Free Render plan sleeps after 15 idle minutes; the first request then takes about a minute.
- Sign-in token is kept in the browser's local storage (protected by a strict content-security policy with no inline or third-party scripts). Email verification is not required to sign up.

## Android app (built in the cloud, no laptop needed)

1. Keep the folder `mobile/` and the file `.github/workflows/android.yml` in your GitHub repo.
2. On GitHub: **Actions > Build Android app > Run workflow**, keep the server address, press the green button.
3. When it finishes (about 5 to 10 minutes), open the run and download **datrix-android-apk**. Unzip it and open `app-debug.apk` on your phone (allow installs from your browser when asked).
4. This is a debug build for your own testing. A Google Play release needs a signed build, a Play developer account (one-time fee) and an app icon; ask for that as the next step.

## Security review (December 2026)

Checked and passing: no known vulnerable dependencies (`npm audit`); no keys or secrets in the project files; unknown browser origins get no CORS access; oversized bodies are refused (413); the app and API send strict security headers (content-security policy with no inline scripts, HSTS, no framing, no sniffing); every page of the app builds its screens with safe text insertion only (a test fails if `innerHTML` or inline handlers appear); a hostile organization name and hostile record names render as plain text and run nothing; one organization cannot read, change or delete another's records (tests, plus deliberately broken code proved the tests catch it); viewers cannot write; roles without records access read nothing; records and audit entries cannot be forged through extra fields.

Accepted risks are listed under Known limits.

## Pre-deploy security checklist

- [ ] Service-account JSON is only in the host's secret settings, not in GitHub (check the repo's file list)
- [ ] `firestore.rules` published and showing deny-all
- [ ] `ALLOWED_ORIGINS` set to your real website addresses only
- [ ] Email/Password sign-in enabled; email verification and password policy decided
- [ ] Smoke test passed against real Firebase (register, invite, sign in as the invited member, deactivate, records)
- [ ] `FIREBASE_WEB_API_KEY` set on the host
- [ ] Record quota added if registration is open to the public
- [ ] Billing alerts/budget set on the Firebase project
- [ ] First platform admin created manually and noted

## Web app (phone-first)

The `web/` folder is the Datrix app screens. The API serves it, so one Render service runs everything.
Set the environment variable `FIREBASE_WEB_API_KEY` (Firebase Project settings > General > Web API key; it is public by design).
In Firebase Console, turn on Authentication > Sign-in method > Email/Password, and make sure Firestore is created.
Browser test: `node e2e/run.js` (needs Playwright; Firebase sign-in is mocked).

## App icon

The icon is drawn from code: `design/glyph.svgfrag` and `scripts/make-icons.js` (a bold D cut into three data layers; blue gradient, gold middle). Run `node scripts/make-icons.js` (needs Playwright) to regenerate every size. The Android workflow turns `mobile/assets/` into all launcher sizes with `@capacitor/assets`. The website uses `web/favicon.svg`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` and `manifest.webmanifest`, so "Add to Home screen" shows the icon too.

## Plans, billing and export (v0.4)

- `src/plans.js` holds the plans, prices (kobo) and limits. Edit it to change them.
- New organizations get a 14-day trial; after a trial or paid period ends they move to Free. Data is never deleted.
- Limits (members, modules, records per type, charts, export) are enforced only when `PLANS_ENFORCED=true`.
- Payments use Paystack: set `PAYSTACK_SECRET_KEY` and `APP_URL` in Render. In the Paystack dashboard set the webhook URL to `https://<your-app>/api/v1/billing/webhook`. The price always comes from the server; the webhook signature is checked.
- Platform billing admins can set a plan by hand: `PUT /api/v1/platform/organizations/:orgId/plan`.
- CSV export per record type (formula-injection safe), audited.
- `web/privacy.html` and `web/terms.html` are DRAFT templates. Fill the brackets and have a lawyer review them.
- Not tested against the real Paystack or real Firebase: payments were tested with a simulated Paystack only.

## v0.5: recycle bin, import, email verification, print

- Deleting a record moves it to a recycle bin for 30 days (More > Recycle bin). Restore or delete for good. Expired items are cleared when the bin is opened.
- Import from CSV: Import button on every record list. First row = column names (labels). Rows are checked one by one; bad rows are reported, good ones are added. 100 rows per request; plan limits apply.
- Email verification: sign-up sends Firebase's verification email. Set `REQUIRE_VERIFIED_EMAIL=true` to require it before an organization can be created. Invited members are verified by setting their password from the invite email.
- Print / PDF: Print button on lists and Reports uses the phone or browser's own print dialog, which can save as PDF.
- Not built (need your accounts or hardware): push notifications, photos and files (Firebase Storage), offline mode, custom domain and branded email, iPhone app.

## v0.6: new organization home

Welcome message with a one-line summary, big coloured module tiles with counts, and "At a glance" cards showing how many records were added in the last 7 days (`recent` in `/reports/overview`; the lookup is a Firestore count with a createdAt filter, tested only against the in-memory store).

## v0.7: owner control room

`GET /platform/overview` (any platform role) returns customer counts, paying/trial/free/lapsed, expected monthly income (sum of active paid plan prices), average per paying, income collected (from paid `paymentIntents`), sign-ups and income by month, plan and type breakdowns, and recent staff actions. The Platform console shows it, plus per-organization search, plan and a manage sheet (set plan by hand, suspend/reactivate). Platform staff see names, plans and totals only.
Not built yet: coupons, broadcast messages, system alerts, failed-payment retries.

## v0.8 (Phase 1: stabilise)

- Request ids on every response (`X-Request-Id`) and in every error (`error.requestId`); one JSON log line per request with no query string, token or body.
- `GET /api/v1/health/ready` checks the database. `node scripts/smoke.js <url>` checks a running server (10 checks).
- docs/REPO_MAP.md (architecture, endpoint inventory), docs/openapi.yaml (endpoint inventory), docs/STAGING.md (environments and variables).
- Tests: 90 run, 90 pass (`npm test`). In-memory store only; real Firebase, Paystack and Render are not covered.

## v0.12 — Staying on Firebase
Decision (19 Dec 2026, owner): Datrix keeps Firebase (Firestore + Auth) as its database for the whole project. The PostgreSQL work from v0.9–v0.11 was removed from the project; a copy is kept in `datrix-postgres-archive.zip` outside the repo in case it is ever wanted again.

## v0.13 — Phase 4: lists, search, links, import
- **Lists load a page at a time.** `GET /records/:module/:type?limit=1..100&cursor=…&q=…` returns `{records, nextCursor, truncated?}`; the app shows 50 and a *Show more* button. No `limit` = old behaviour (newest 200).
- **Search** looks through the newest 2,000 records of the type (all fields, every word must match). If that is not enough it says so and offers *Search older records*.
- **Links remember the record id** (`<field>Id`) next to the name. Two records with the same name are shown apart in the picker (with a hint such as "added 2026-12-19"); a link by name that matches two records is refused, never guessed. Renaming a record updates the records linked to it (up to 400 at once). Old links that only have a name follow a rename only when that name belonged to exactly one record.
- **Import shows where each column goes** (best guess, editable), a preview of the first rows and what is still missing, before anything is added. Imported rows get distinct creation times so paging cannot skip them.
- Tests: 103 (13 new in `tests/records-phase4.test.js`); `e2e/phase4.js` checks it on a phone-size screen.
