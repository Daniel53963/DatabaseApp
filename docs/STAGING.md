# Staging and environment guide

Use a **separate Render service and a separate Firebase project** for staging, so test data and test keys never touch production.

## Environment variables (Render, Environment tab)

| Variable | Staging | Production | Notes |
| --- | --- | --- | --- |
| NODE_VERSION | 22 | 22 | |
| FIREBASE_SERVICE_ACCOUNT_JSON | staging project's key | production key | Secret. Paste only into Render. |
| FIREBASE_WEB_API_KEY | staging web key | production web key | Public key, safe to share |
| ALLOWED_ORIGINS | optional | optional | Only needed for a separate web origin |
| APP_URL | staging URL | production URL | No slash at the end |
| PAYSTACK_SECRET_KEY | sk_test_... | sk_live_... | Secret. Never in GitHub |
| PLANS_ENFORCED | true (test it) | true after staging proof | Limits are only enforced when true |
| REQUIRE_VERIFIED_EMAIL | true | true | Blocks organization creation until email is verified |

## Check a deployment

```
node scripts/smoke.js https://<your-service>.onrender.com
```

It checks health and readiness, the web app and config, security headers, that anonymous calls are refused, that the billing webhook rejects unsigned calls, and CORS. It needs no credentials. Every line should say PASS.

## Reading logs

Each request writes one JSON line: time, request id, method, path (no query string), status, milliseconds and user id. A user who reports an error can send the `requestId` shown in the error response; search the logs for it. Tokens, headers and request bodies are never logged.
