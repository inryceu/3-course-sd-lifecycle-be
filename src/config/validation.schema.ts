import * as Joi from 'joi';

const DURATION_PATTERN = /^(\d+)([smhd])$/;
const SECONDS_PER_UNIT: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
const MAX_ACCESS_TOKEN_SECONDS = 3600;

const accessTokenLifetime = Joi.string()
  .pattern(DURATION_PATTERN)
  .custom((value: string, helpers) => {
    const match = DURATION_PATTERN.exec(value);
    if (!match) return helpers.error('any.invalid');
    const seconds = parseInt(match[1], 10) * SECONDS_PER_UNIT[match[2]];
    if (seconds > MAX_ACCESS_TOKEN_SECONDS) {
      return helpers.error('any.custom', {
        error: new Error('JWT_EXPIRES_IN must be <= 1h (3600s)'),
      });
    }
    return value;
  })
  .default('1h');

const isProduction = Joi.valid('production');

const placeholderPatterns = ['change-me', 'default', 'example', 'your-', 'placeholder'];

const noPlaceholderSecret = Joi.string()
  .min(32)
  .custom((value: string, helpers) => {
    const lower = value.toLowerCase();
    if (placeholderPatterns.some((pattern) => lower.includes(pattern))) {
      return helpers.error('any.invalid');
    }
    return value;
  });

const encryptionKey = Joi.string().hex().length(64).required();

// A key that is one short block repeated (the published 0123456789abcdef x4, all zeros, ...)
// is either the example value from the repo or not random; production refuses it.
const REPEATED_BLOCK = /^(.{1,16})\1+$/;
const randomEncryptionKey = encryptionKey.custom((value: string, helpers) =>
  REPEATED_BLOCK.test(value.toLowerCase()) ? helpers.error('any.invalid') : value,
);

/**
 * Validation schema for environment variables.
 * The application refuses to start when a required variable is missing or invalid.
 * Secrets have no defaults on purpose.
 */
export const validationSchema = Joi.object({
  // Application
  NODE_ENV: Joi.string().valid('development', 'production', 'test').required(),
  PORT: Joi.number().port().min(1).default(3000),
  API_PREFIX: Joi.string().default('api/v1'),
  FRONTEND_URL: Joi.string()
    .uri()
    .required()
    .when('NODE_ENV', { is: isProduction, then: Joi.string().uri({ scheme: ['https'] }) }),
  // Number of reverse proxies in front of the app (nginx = 1); makes req.ip the real client.
  TRUST_PROXY: Joi.number().integer().min(0).default(0),
  // Swagger UI at <API_PREFIX>/docs; unset = on outside production, off in production.
  SWAGGER_ENABLED: Joi.boolean().optional(),
  // Rate limits per client (T-36): global per minute, register/login per 5 minutes.
  RATE_LIMIT_PER_MINUTE: Joi.number().integer().min(1).default(100),
  RATE_LIMIT_REGISTER: Joi.number().integer().min(1).default(5),
  RATE_LIMIT_LOGIN: Joi.number().integer().min(1).default(10),

  // Database
  DATABASE_HOST: Joi.string().hostname().required(),
  DATABASE_PORT: Joi.number().port().min(1).default(5432),
  DATABASE_USERNAME: Joi.string().required(),
  DATABASE_PASSWORD: Joi.string().required(),
  DATABASE_NAME: Joi.string().required(),
  DATABASE_LOGGING: Joi.boolean().default(false),
  DATABASE_POOL_MAX: Joi.number().integer().min(1).default(10),

  // Authentication
  JWT_SECRET: Joi.string()
    .min(32)
    .required()
    .when('NODE_ENV', {
      is: isProduction,
      then: noPlaceholderSecret,
      otherwise: Joi.string().min(32).required(),
    }),
  JWT_EXPIRES_IN: accessTokenLifetime,
  BCRYPT_ROUNDS: Joi.number().integer().min(10).max(15).default(10),

  // Jira OAuth 2.0 (3LO)
  JIRA_CLIENT_ID: Joi.string().required(),
  JIRA_CLIENT_SECRET: Joi.string().required(),
  JIRA_REDIRECT_URI: Joi.string()
    .uri()
    .required()
    .when('NODE_ENV', {
      is: isProduction,
      then: Joi.string().uri({ scheme: ['https'] }),
    }),
  JIRA_SCOPES: Joi.string().default(
    'read:jira-work,write:jira-work,read:jira-user,manage:jira-webhook,offline_access',
  ),
  JIRA_WEBHOOK_URL: Joi.string()
    .uri()
    .optional()
    .when('NODE_ENV', { is: isProduction, then: Joi.string().uri({ scheme: ['https'] }) }),
  JIRA_AUTH_BASE_URL: Joi.string()
    .uri()
    .default('https://auth.atlassian.com')
    .when('NODE_ENV', { is: isProduction, then: Joi.string().uri({ scheme: ['https'] }) }),
  JIRA_API_BASE_URL: Joi.string()
    .uri()
    .default('https://api.atlassian.com')
    .when('NODE_ENV', { is: isProduction, then: Joi.string().uri({ scheme: ['https'] }) }),

  // Crypto - TOKEN_ENCRYPTION_KEY must be 32 bytes (64 hex chars) for AES-256-GCM
  TOKEN_ENCRYPTION_KEY: encryptionKey.when('NODE_ENV', {
    is: isProduction,
    then: randomEncryptionKey,
  }),

  // Webhook
  WEBHOOK_SECRET: Joi.string()
    .min(32)
    .required()
    .when('NODE_ENV', { is: isProduction, then: noPlaceholderSecret }),

  // Deadline reminders: seconds between scheduler runs, 0 turns the scheduler off
  REMINDER_INTERVAL_SECONDS: Joi.number().integer().min(0).default(60),

  // Realtime heartbeat in milliseconds (Socket.IO defaults)
  REALTIME_PING_INTERVAL_MS: Joi.number().integer().positive().default(25000),
  REALTIME_PING_TIMEOUT_MS: Joi.number().integer().positive().default(20000),

  // Jira sync outbox (T-35). Defaults mirror src/common/outbox/outbox.config.ts, which reads them.
  // 0 disables the background poll loop (tests drive the worker directly).
  OUTBOX_POLL_INTERVAL_SECONDS: Joi.number().integer().min(0).default(5),
  OUTBOX_BATCH_SIZE: Joi.number().integer().min(1).default(20),
  OUTBOX_CONCURRENCY: Joi.number().integer().min(1).default(5),
  OUTBOX_MAX_ATTEMPTS: Joi.number().integer().min(1).default(10000),
  OUTBOX_MAX_AGE_HOURS: Joi.number().integer().min(1).default(24),
  OUTBOX_BASE_DELAY_MS: Joi.number().integer().min(1).default(1000),
  OUTBOX_MAX_DELAY_MS: Joi.number().integer().min(1).default(45000),
  OUTBOX_LOCK_STALE_MS: Joi.number().integer().min(1).default(30000),
  OUTBOX_SENT_RETENTION_DAYS: Joi.number().integer().min(1).default(7),

  // Days a Jira sync log row is kept; the 6-hourly webhook sweep purges older rows.
  SYNC_LOG_RETENTION_DAYS: Joi.number().integer().min(1).default(30),
}).required();

/** Converts a Joi validation error to one readable message listing every problem. */
export function formatValidationError(error: Joi.ValidationError): string {
  return error.details.map((detail) => `${detail.path.join('.')}: ${detail.message}`).join('; ');
}
