const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
const { AppError } = require('./errors');
const { requestContext } = require('./requestContext');

function limiter({ windowMs, limit }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.', requestId: req.id } }),
  });
}

// store: the database (Firestore or in-memory for tests). auth: the identity provider.
function createApp({ store, auth, config = {} }) {
  const app = express();
  const allowedOrigins = config.allowedOrigins || [];

  app.disable('x-powered-by');
  app.use(requestContext({ log: config.requestLog }));
  app.set('trust proxy', config.trustProxy ?? 1); // needed so rate limits see real client IPs behind a host
  // Strict content-security policy: only our own scripts and styles run, and the page may only
  // talk to this API and Firebase sign-in. Even if someone injects markup, it cannot run script.
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'", 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
  }));
  app.use(cors({
    origin(origin, cb) {
      // No Origin header = a native app or server-to-server call. Browsers must be on the allow-list.
      cb(null, !origin || allowedOrigins.includes(origin));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  }));
  // Bulk import sends many rows at once, so that one route gets a larger (still limited) body size.
  app.use('/api/v1/records', (req, res, next) => (req.method === 'POST' && req.path.endsWith('/import')
    ? express.json({ limit: '200kb' })(req, res, next) : next()));
  // rawBody is kept only so the payment webhook signature can be checked.
  app.use(express.json({ limit: '10kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));

  const rl = config.rateLimits || {};
  app.use(limiter({ windowMs: 15 * 60 * 1000, limit: rl.global ?? 600 }));
  const limiters = { register: limiter({ windowMs: 60 * 60 * 1000, limit: rl.register ?? 10 }) };

  const deps = { store, auth, limiters, billing: config.billing || {}, requireVerifiedEmail: Boolean(config.requireVerifiedEmail), migration: config.migration || null };
  const api = express.Router();
  // Liveness: the process is up. Readiness: it can also reach the database. Neither exposes any detail.
  api.get('/health', (_req, res) => res.json({ status: 'ok' }));
  api.get('/health/ready', async (_req, res) => {
    try {
      await store.list('organizations', { limit: 1 });
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  api.use(require('./routes/me')(deps));
  api.use(require('./routes/organizations')(deps));
  api.use(require('./routes/roles')(deps));
  api.use(require('./routes/members')(deps));
  api.use(require('./routes/modules')(deps));
  api.use(require('./routes/records')(deps));
  api.use(require('./routes/reports')(deps));
  api.use(require('./routes/trash')(deps));
  api.use(require('./routes/billing')(deps));
  api.use(require('./routes/audit')(deps));
  api.use(require('./routes/platform')(deps));
  api.use(require('./routes/migration')(deps));
  app.use('/api/v1', api);

  // The web app. /config.js hands the browser its (public) Firebase web key from the environment,
  // so the key never needs to be edited into a file. Only the web/ folder is ever served.
  const webDir = config.webDir || path.join(__dirname, '..', 'web');
  app.get('/config.js', (_req, res) => {
    res.set({ 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    res.send(`window.DATRIX_CONFIG=${JSON.stringify({ apiKey: config.webApiKey || '', apiBase: '' })};`);
  });
  app.use(express.static(webDir, { dotfiles: 'ignore', index: 'index.html', setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Route not found.')));

  // Central error handler: expected errors keep their message, unexpected ones are hidden.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    const requestId = req.id;
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details, requestId } });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'The request body is not valid JSON.', requestId } });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.', requestId } });
    }
    // Only the message and the request id are logged, never the request itself.
    console.error(JSON.stringify({ level: 'error', id: requestId, message: err.message }));
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong.', requestId } });
  });

  return app;
}

module.exports = { createApp };
