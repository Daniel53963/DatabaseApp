const { randomUUID } = require('node:crypto');

const SAFE_ID = /^[A-Za-z0-9_.-]{8,64}$/;

// Gives every request an id (kept from the caller if it looks safe) so a problem a user reports can be
// found in the logs. Logs one JSON line per request: method, path WITHOUT the query string, status and
// time. Never logs headers, bodies or tokens.
function requestContext({ log } = {}) {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    req.id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
    res.set('X-Request-Id', req.id);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      if (!log) return;
      log({
        t: new Date().toISOString(), id: req.id, method: req.method, path: req.path, status: res.statusCode,
        ms: Math.round(Number(process.hrtime.bigint() - started) / 1e6), uid: req.user?.uid || null,
      });
    });
    next();
  };
}

module.exports = { requestContext };
