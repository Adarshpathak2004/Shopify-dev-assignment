const { z } = require('zod');

const schema = z
  .object({
    SHOPIFY_SHOP_DOMAIN: z.string().regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i, 'must look like store.myshopify.com'),
    SHOPIFY_CLIENT_ID: z.string().optional().default(''),
    SHOPIFY_CLIENT_SECRET: z.string().min(1, 'required (also used to verify webhook HMAC)'),
    SHOPIFY_ACCESS_TOKEN: z.string().optional().default(''),
    SHOPIFY_API_VERSION: z.string().regex(/^\d{4}-(01|04|07|10)$/).default('2026-04'),
    API_BEARER_TOKEN: z.string().min(16, 'must be at least 16 chars'),
    CORS_ALLOWED_ORIGINS: z.string().default(''),
    PORT: z.coerce.number().int().default(3001),
    DATABASE_PATH: z.string().default('./data/app.sqlite'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    CACHE_TTL_SECONDS: z.coerce.number().int().min(0).default(30),
    SHOPIFY_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(4),
    SHOPIFY_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(120),
  })
  .refine((e) => e.SHOPIFY_ACCESS_TOKEN || e.SHOPIFY_CLIENT_ID, {
    message: 'Provide SHOPIFY_CLIENT_ID (client credentials) or SHOPIFY_ACCESS_TOKEN (static token)',
    path: ['SHOPIFY_CLIENT_ID'],
  });

/** Validate env; reports variable NAMES and reasons only, never values. */
function loadConfig(env = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => ` - ${i.path.join('.') || 'env'}: ${i.message}`);
    const err = new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
    err.code = 'INVALID_ENV';
    throw err;
  }
  const e = parsed.data;
  return {
    shop: e.SHOPIFY_SHOP_DOMAIN.toLowerCase(),
    clientId: e.SHOPIFY_CLIENT_ID,
    clientSecret: e.SHOPIFY_CLIENT_SECRET,
    staticToken: e.SHOPIFY_ACCESS_TOKEN,
    apiVersion: e.SHOPIFY_API_VERSION,
    apiBearerToken: e.API_BEARER_TOKEN,
    corsOrigins: e.CORS_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    port: e.PORT,
    databasePath: e.DATABASE_PATH,
    logLevel: e.LOG_LEVEL,
    cacheTtlSeconds: e.CACHE_TTL_SECONDS,
    maxRetries: e.SHOPIFY_MAX_RETRIES,
    timeoutMs: e.SHOPIFY_TIMEOUT_MS,
    rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
  };
}

module.exports = { loadConfig };

