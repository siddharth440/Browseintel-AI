const path = require('path');
const dotenv = require('dotenv');

const ROOT_DIR = path.resolve(__dirname, '../..');
dotenv.config({ path: path.join(ROOT_DIR, '.env') });

function parseBoolean(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  return String(val).toLowerCase() === 'true';
}

function parseIntBounded(val, fallback, min, max) {
  const parsed = Number.parseInt(val, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parseAllowedDomains(raw) {
  const defaults = [
    'en.wikipedia.org',
    'news.ycombinator.com',
    'httpbin.org',
    'books.toscrape.com',
    'quotes.toscrape.com',
    'example.com',
  ];
  if (!raw || typeof raw !== 'string') return defaults;
  return raw
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

function resolveDataPath(relOrAbs, fallbackRel) {
  const target = relOrAbs || fallbackRel;
  return path.isAbsolute(target) ? target : path.resolve(ROOT_DIR, target);
}

const config = {
  rootDir: ROOT_DIR,
  port: parseIntBounded(process.env.PORT, 3000, 1, 65535),
  nodeEnv: process.env.NODE_ENV || 'development',
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
  maxExecutionSteps: parseIntBounded(process.env.MAX_EXECUTION_STEPS, 20, 1, 50),
  taskTimeoutMs: parseIntBounded(process.env.TASK_TIMEOUT_MS, 180000, 5000, 600000),
  stepTimeoutMs: parseIntBounded(process.env.STEP_TIMEOUT_MS, 30000, 1000, 120000),
  maxRetriesPerStep: parseIntBounded(process.env.MAX_RETRIES_PER_STEP, 2, 0, 5),
  allowedDomains: parseAllowedDomains(process.env.ALLOWED_DOMAINS),
  allowControlledTestLab: parseBoolean(process.env.ALLOW_CONTROLLED_TEST_LAB, true),
  headlessBrowser: parseBoolean(process.env.HEADLESS_BROWSER, true),
  rateLimitWindowMs: parseIntBounded(process.env.RATE_LIMIT_WINDOW_MS, 60000, 1000, 3600000),
  rateLimitMaxRequests: parseIntBounded(process.env.RATE_LIMIT_MAX_REQUESTS, 120, 10, 5000),
  logRetentionDays: parseIntBounded(process.env.LOG_RETENTION_DAYS, 30, 1, 365),
  sqliteDbPath: resolveDataPath(process.env.SQLITE_DB_PATH, './data/browserintel.db'),
  executionLogsDir: resolveDataPath(process.env.EXECUTION_LOGS_DIR, './data/logs'),
  screenshotsDir: resolveDataPath(process.env.SCREENSHOTS_DIR, './data/screenshots'),
  downloadsDir: resolveDataPath(process.env.DOWNLOADS_DIR, './data/downloads'),
};

function hasLiveGeminiKey() {
  const k = config.geminiApiKey;
  return Boolean(k && k !== 'your_gemini_api_key_here' && k.length > 12);
}

module.exports = {
  config,
  hasLiveGeminiKey,
};
