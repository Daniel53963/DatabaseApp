# Datrix repository map (Phase 1 baseline)

## Architecture today

```
Browser / Android (Capacitor, loads the live URL)
        |  HTTPS
Express 5 app (src/app.js): request id -> helmet CSP -> CORS -> body limits -> rate limits
        |
routes (src/routes/*.js): authenticate -> tenant -> requirePermission -> Zod validate -> logic
        |                     \
store interface (src/store)     auth interface (src/auth)
  FirestoreStore (production)     FirebaseAuth (production)
  MemoryStore (tests)             TestAuth (tests)
        |
Firestore: organizations/{orgId}/... (deny-all rules, access only through this API)
```

Decision 19 Dec 2026: the store stays Firestore (the PostgreSQL plan was dropped, see DECISIONS.md). Firebase Authentication stays.

## Folders

| Path | Contents |
| --- | --- |
| src/app.js, server.js | App wiring, production start |
| src/requestContext.js | Request id and structured request log |
| src/routes/ | One file per area (me, organizations, members, roles, modules, records, reports, trash, billing, audit, platform) |
| src/moduleSchemas.js | 8 modules, 33 record types, fields, groupings |
| src/permissions.js, plans.js | 11 permissions, built-in roles, module catalogue; plans, prices and limits |
| src/store/, src/auth/ | Database and identity adapters (real and test) |
| web/ | Browser app (app.js, styles.css, index.html, privacy and terms drafts) |
| mobile/, .github/workflows/android.yml | Capacitor Android wrapper and debug APK build |
| tests/, e2e/ | API tests (node:test + supertest) and browser tests (Playwright) |
| scripts/ | Icon generation, platform-admin creation, smoke test |
| docs/ | This map, OpenAPI inventory, staging guide |

## Endpoint inventory (36 routes)

| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| GET | /api/v1/health | none | Liveness |
| GET | /api/v1/health/ready | none | Readiness: can reach the database |
| GET | /api/v1/me | signed in | Current user, organization, permissions, platform role |
| POST | /api/v1/organizations | signed in, no organization | Create the organization (rate limited; email verification optional by setting) |
| GET | /api/v1/organization | organization.read | Read organization |
| PATCH | /api/v1/organization | organization.manage | Rename organization |
| GET | /api/v1/members | members.read | List members |
| POST | /api/v1/members | members.manage | Invite a member (sends password-setup email) |
| PATCH | /api/v1/members/{uid} | members.manage | Change role or active state |
| GET | /api/v1/roles | roles.read | List roles |
| POST | /api/v1/roles | roles.manage | Create a custom role |
| PATCH | /api/v1/roles/{roleId} | roles.manage | Edit a custom role |
| DELETE | /api/v1/roles/{roleId} | roles.manage | Delete a custom role |
| GET | /api/v1/modules | modules.read | Module catalogue with entities |
| PUT | /api/v1/modules/{moduleId} | modules.manage | Switch a module on or off (plan limit applies) |
| GET | /api/v1/records/{module}/{entity} | records.read | List newest 200 records |
| POST | /api/v1/records/{module}/{entity} | records.write | Create a record (plan limit applies) |
| PATCH | /api/v1/records/{module}/{entity}/{id} | records.write | Update a record |
| DELETE | /api/v1/records/{module}/{entity}/{id} | records.write | Move a record to the recycle bin |
| GET | /api/v1/records/{module}/{entity}/options | records.read | Pick-list values for linked fields |
| GET | /api/v1/records/{module}/{entity}/export.csv | records.read | CSV export, newest 5000 (plan: export) |
| POST | /api/v1/records/{module}/{entity}/import | records.write | Import up to 100 rows per call |
| GET | /api/v1/trash | records.write | Recycle bin (30 days) |
| POST | /api/v1/trash/{id}/restore | records.write | Restore a deleted record |
| DELETE | /api/v1/trash/{id} | records.write | Delete permanently |
| GET | /api/v1/reports/overview | records.read | Totals, charts, sums (sample of 500 for sums) |
| GET | /api/v1/audit-logs | audit.read | Activity log |
| GET | /api/v1/billing | organization.read | Plan, usage, catalogue |
| POST | /api/v1/billing/checkout | organization.manage | Start a Paystack payment |
| POST | /api/v1/billing/verify | organization.manage | Verify a payment after redirect |
| POST | /api/v1/billing/webhook | Paystack signature | Payment webhook |
| GET | /api/v1/platform/organizations | platform admin | List organizations with plan |
| GET | /api/v1/platform/overview | platform admin | Owner overview |
| PATCH | /api/v1/platform/organizations/{orgId} | super_admin, support_admin | Suspend or reactivate |
| PUT | /api/v1/platform/organizations/{orgId}/plan | super_admin, billing_admin | Set a plan by hand |

## Module and record-type inventory

Unchanged from src/moduleSchemas.js: students_and_classes (7), patients_and_appointments (4), inventory_and_sales (4), rooms_and_bookings (3), members_and_giving (4), projects_and_donors (4), staff_and_payroll (4), attendance (3) = 33 types.

## Gap register

See the Phase 0 report. Open P0/P1 items: stable record ids for links, server-side pagination and search, full-dataset reports, import preview and mapping, invoices and subscription history, expanded permissions, backups, monitoring, live Firebase/Paystack/Render verification, plan enforcement on.

## Test inventory

Run `npm test`. The suite uses an in-memory store and a fake identity provider, so it does not prove real Firebase or Paystack behaviour.
