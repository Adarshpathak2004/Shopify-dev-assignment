const { z } = require('zod');

const schema = z.object({
  PORT: z.coerce.number().int().default(3002),
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:3002'),
  DATABASE_PATH: z.string().default('./data/master-logs.sqlite'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  SHOPIFY_CLIENT_ID: z.string().default(''),
  SHOPIFY_CLIENT_SECRET: z.string().min(1, 'required: verifies webhook + OAuth HMACs'),
  SHOPIFY_API_VERSION: z.string().regex(/^\d{4}-(01|04|07|10)$/).default('2026-04'),
  SHOPIFY_SCOPES: z.string().default('read_products,read_themes,read_discounts,read_content'),

  ENCRYPTION_KEY: z.string().refine((k) => {
    try { return Buffer.from(k, 'base64').length === 32; } catch { return false; }
  }, 'must be 32 random bytes, base64 encoded (openssl rand -base64 32)'),
  JWT_SECRET: z.string().min(32, 'at least 32 chars'),
  DEPLOYMENT_WEBHOOK_SECRET: z.string().min(16, 'at least 16 chars'),
  INTERNAL_AUDIT_TOKEN: z.string().min(16, 'at least 16 chars'),

  EVENTS_POLL_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(0),
  ATTRIBUTION_WINDOW_SECONDS: z.coerce.number().int().min(5).default(180),
  RETENTION_MONTHS: z.coerce.number().int().min(1).default(13),
  RAW_PAYLOAD_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),

  SLACK_WEBHOOK_URL: z.string().default(''),
  DEPLOY_WINDOW_DAYS: z.string().default('1-5'),         // ISO weekdays Mon=1..Sun=7, IST
  DEPLOY_WINDOW_START: z.string().regex(/^\d{2}:\d{2}$/).default('10:00'),
  DEPLOY_WINDOW_END: z.string().regex(/^\d{2}:\d{2}$/).default('18:00'),
  DEPLOY_WINDOW_ENABLED: z.enum(['true', 'false']).default('true'),
});

function loadConfig(env = process.env) {
  const r = schema.safeParse(env);
  if (!r.success) {
    const err = new Error(`Invalid environment configuration:\n${r.error.issues.map((i) => ` - ${i.path.join('.')}: ${i.message}`).join('\n')}`);
    err.code = 'INVALID_ENV';
    throw err;
  }
  const e = r.data;
  return {
    port: e.PORT, baseUrl: e.PUBLIC_BASE_URL.replace(/\/$/, ''), databasePath: e.DATABASE_PATH, logLevel: e.LOG_LEVEL,
    clientId: e.SHOPIFY_CLIENT_ID, clientSecret: e.SHOPIFY_CLIENT_SECRET, apiVersion: e.SHOPIFY_API_VERSION, scopes: e.SHOPIFY_SCOPES,
    encryptionKey: Buffer.from(e.ENCRYPTION_KEY, 'base64'), jwtSecret: e.JWT_SECRET,
    deploymentSecret: e.DEPLOYMENT_WEBHOOK_SECRET, internalAuditToken: e.INTERNAL_AUDIT_TOKEN,
    pollIntervalSeconds: e.EVENTS_POLL_INTERVAL_SECONDS, attributionWindowSeconds: e.ATTRIBUTION_WINDOW_SECONDS,
    retentionMonths: e.RETENTION_MONTHS, rawPayloadRetentionDays: e.RAW_PAYLOAD_RETENTION_DAYS,
    slackWebhookUrl: e.SLACK_WEBHOOK_URL,
    deployWindow: { enabled: e.DEPLOY_WINDOW_ENABLED === 'true', days: e.DEPLOY_WINDOW_DAYS, start: e.DEPLOY_WINDOW_START, end: e.DEPLOY_WINDOW_END },
  };
}

module.exports = { loadConfig };

