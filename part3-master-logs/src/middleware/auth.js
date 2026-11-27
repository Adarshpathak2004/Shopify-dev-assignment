const { verifyJwt } = require('../utils/security');

/** JWT bearer auth. The user and permitted stores are re-read from the DB on every request, so revoking access is immediate. */
function authenticate(db, secret) {
  return (req, res, next) => {
    const h = req.get('authorization') || '';
    const claims = h.startsWith('Bearer ') ? verifyJwt(h.slice(7), secret) : null;
    const user = claims && db.prepare('SELECT id, email, role FROM dashboard_users WHERE id=?').get(claims.sub);
    if (!user) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Login required', details: null } });
    user.storeIds = db.prepare('SELECT store_id FROM user_store_access WHERE user_id=?').all(user.id).map((r) => r.store_id);
    req.user = user;
    next();
  };
}

const requireAdmin = (req, res, next) => (req.user?.role === 'admin' ? next() : res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Admin role required', details: null } }));

/** Tiny in-memory limiter (per key) for login attempts. */
function attemptLimiter(max = 8, windowMs = 60000) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    arr.push(now); hits.set(key, arr);
    return arr.length <= max;
  };
}

module.exports = { authenticate, requireAdmin, attemptLimiter };

