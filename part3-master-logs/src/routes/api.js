const express = require('express');
const { z } = require('zod');
const { verifyPassword, signJwt, safeEqual } = require('../utils/security');
const { authenticate, requireAdmin, attemptLimiter } = require('../middleware/auth');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

module.exports = function apiRoutes({ config, db, stores, activities, ingest, processor, queue, bus }) {
  const r = express.Router();
  const auth = authenticate(db, config.jwtSecret);
  const loginOk = attemptLimiter();
  const audit = (userId, action, detail) => db.prepare('INSERT INTO access_audit (user_id, action, detail, at) VALUES (?,?,?,?)').run(userId, action, JSON.stringify(detail), new Date().toISOString());

  // ---- auth ----
  r.post('/auth/login', express.json({ limit: '10kb' }), (req, res) => {
    const p = z.object({ email: z.string().email(), password: z.string().min(1).max(200) }).safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'email and password required', details: null } });
    if (!loginOk(`${req.ip}:${p.data.email}`)) return res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts', details: null } });
    const u = db.prepare('SELECT * FROM dashboard_users WHERE email=?').get(p.data.email.toLowerCase());
    if (!u || !verifyPassword(p.data.password, u.password_hash)) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Invalid credentials', details: null } });
    res.json({ token: signJwt({ sub: u.id, role: u.role }, config.jwtSecret), user: { email: u.email, role: u.role } });
  });
  r.get('/auth/me', auth, (req, res) => res.json({ email: req.user.email, role: req.user.role, store_ids: req.user.storeIds }));

  // ---- internal audit (custom app instrumentation; separate shared token, not a user session) ----
  r.post('/internal/audit', express.json({ limit: '50kb' }), (req, res) => {
    const given = (req.get('authorization') || '').replace(/^Bearer /, '');
    if (!safeEqual(given, config.internalAuditToken)) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Invalid token', details: null } });
    res.status(201).json(ingest.internalAudit(req.body, processor));
  });

  r.use(auth);
  r.use(express.json({ limit: '50kb' }));

  // ---- stores ----
  r.get('/stores', (req, res) => res.json({ data: stores.list(req.user.storeIds) }));
  r.post('/stores/connect', requireAdmin, wrap(async (req, res) => {
    const p = z.object({
      shop_domain: z.string().regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i), store_name: z.string().max(100).optional(),
      access_token: z.string().min(10).optional(), client_id: z.string().optional(), client_secret: z.string().optional(),
    }).strict().refine((b) => b.access_token || (b.client_id && b.client_secret), 'provide access_token or client_id + client_secret').safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid connect payload', details: p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } });
    const out = await stores.connectManual(p.data, req.user.id);
    audit(req.user.id, 'store_connect', { shop: p.data.shop_domain });
    res.status(201).json(out);
  }));
  r.post('/stores/:id/disconnect', requireAdmin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!req.user.storeIds.includes(id)) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Store not found', details: null } });
    const out = await stores.disconnect(id);
    audit(req.user.id, 'store_disconnect', { store_id: id });
    res.json(out);
  }));

  // ---- activities (every query is tenant constrained inside ActivityService) ----
  r.get('/activities/summary', (req, res) => res.json(activities.summary(req.user.storeIds, req.query)));
  r.get('/activities/export', requireAdmin, wrap(async (req, res) => {
    activities.where(req.user.storeIds, req.query); // validate/authorize BEFORE writing headers
    audit(req.user.id, 'export_csv', { filters: req.query });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="activities.csv"');
    await activities.exportCsv(req.user.storeIds, req.query, res);
  }));
  r.get('/activities/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    const onActivity = (e) => { if (req.user.storeIds.includes(e.store_id)) res.write(`event: activity\ndata: ${JSON.stringify(e)}\n\n`); };
    bus.on('activity', onActivity);
    const hb = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(hb); bus.off('activity', onActivity); });
  });
  r.get('/activities', (req, res) => res.json(activities.list(req.user.storeIds, req.query)));
  r.get('/activities/:id', (req, res) => {
    const a = activities.get(req.user.storeIds, Number(req.params.id));
    if (!a) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Activity not found', details: null } });
    res.json({ data: a });
  });

  // ---- queue / dead-letter ----
  r.get('/admin/jobs/dead', requireAdmin, (_req, res) => res.json({ data: queue.listDead() }));
  r.post('/admin/jobs/:id/requeue', requireAdmin, (req, res) => {
    const ok = queue.requeueDead(Number(req.params.id));
    if (ok) setImmediate(() => queue.runDue().catch(() => {}));
    res.status(ok ? 200 : 404).json(ok ? { requeued: true } : { error: { code: 'NOT_FOUND', message: 'No such dead-letter job', details: null } });
  });
  return r;
};

