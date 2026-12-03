# Datrix API (Slice 1)

Datrix is a multi-tenant platform where independent organizations (schools, hospitals, shops, companies, hotels, churches, NGOs and others) register, receive an isolated workspace, manage their own users, roles and permissions, and switch on the modules they need.

This repository is **Slice 1: the secure backend**. The web/mobile app (HTML/CSS/JS + Capacitor) comes in the next slice and will call this API.

## What is built and tested

| Area | What it does |
|---|---|
| Organization registration | Any signed-in user can create an organization and becomes its first administrator |
| One account, one organization | Enforced in the database inside a transaction |
| Roles & permissions | 4 built-in roles + organization-created custom roles; 11 central permissions |
| Members | Invite, change role, deactivate/reactivate; deactivated users lose access on their next request |
| Modules | Catalog of 8 modules; each organization switches on only what it needs |
| Audit log | Every change is recorded with who did it and when, in the same transaction as the change |
| Platform admins | Stored in a separate collection with their own roles; can list and suspend organizations but cannot see members or records |

**Test status:** 39 automated tests pass (`npm test`). They run against an in-memory database, so they prove the API logic, not the connection to real Firebase (see "Not yet verified").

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
| `GET /audit-logs` | `audit.read` |
| `GET /platform/organizations`, `PATCH /platform/organizations/:id` | platform admin (suspend: super or support admin) |

Send `Authorization: Bearer <Firebase ID token>` on every request except `/health`.
Errors always look like `{ "error": { "code", "message", "details" } }`.

## Not yet verified (be honest before going live)

- The Firestore and Firebase Auth adapters (`src/store/firestoreStore.js`, `src/auth/firebaseAuth.js`) have **not** been run against real Firebase yet. The first real-Firebase smoke test (register, invite, deactivate) must pass before launch.
- The Firestore rules are deny-all and have not been run in the emulator.
- Invited members receive a password-setup link in the API response. Sending it by email is not built yet.
- No web or mobile screens yet; no module data screens yet.

## Pre-deploy security checklist

- [ ] Service-account JSON is only in the host's secret settings, not in GitHub (check the repo's file list)
- [ ] `firestore.rules` published and showing deny-all
- [ ] `ALLOWED_ORIGINS` set to your real website addresses only
- [ ] Email/Password sign-in enabled; email verification and password policy decided
- [ ] Smoke test passed against real Firebase
- [ ] Billing alerts/budget set on the Firebase project
- [ ] First platform admin created manually and noted
