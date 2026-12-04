import { z } from 'zod';

// Fail fast at boot: a wrong environment must stop the server, not a
// receptionist at 7 a.m. (cahier section 3.1 — env validated by Zod).

// .env files only hold strings — an optional variable left as `VAR=` must
// count as "not set", not fail URL validation (empty string is falsy, so the
// consumers below already treat it as absent).
const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optionalUrl = z.preprocess(emptyToUndefined, z.string().url().optional());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug']).default('info'),

  MONGODB_URI: z.string().url(),
  MONGODB_URI_TEST: optionalUrl,

  JWT_ACCESS_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL: z.string().regex(/^\d+[smh]$/, 'Must be like 15m, 30s or 1h').default('15m'),
  REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  CORS_ORIGINS: z.string().default(''),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().positive().default(600),

  AVG_CONSULTATION_MINUTES: z.coerce.number().int().min(1).max(240).default(10),

  // Section 26 — clinic images (optional: the feature answers 503 when absent).
  S3_ENDPOINT: optionalUrl,
  S3_REGION: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_PUBLIC_BASE_URL: optionalUrl,
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error(
    '[api] Invalid environment — fix these and restart:\n' +
      parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'),
  );
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
