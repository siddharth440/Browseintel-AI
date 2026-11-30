const { config } = require('../config/env');

const SECRET_PATTERNS = [
  // Google / Gemini API keys
  /\bAIza[0-9A-Za-z\-_]{20,}\b/g,
  // OpenAI / Anthropic / generic sk- keys
  /\bsk-[A-Za-z0-9\-_]{16,}\b/g,
  // GitHub tokens
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  // Bearer tokens
  /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
  // Key/value pairs in query strings or JSON
  /((?:api[_-]?key|secret|token|password|passwd|authorization|cookie|private[_-]?key)\s*[:=]\s*["']?)([^"'\s&,}]{6,})/gi,
];

function redactString(input, extraSecrets = []) {
  if (input === null || input === undefined) return input;
  let text = String(input);

  const secretsToRedact = [
    config.geminiApiKey,
    process.env.GEMINI_API_KEY,
    ...extraSecrets,
  ].filter((s) => s && s !== 'your_gemini_api_key_here' && s.length >= 8);

  for (const secret of secretsToRedact) {
    if (text.includes(secret)) {
      text = text.split(secret).join('[REDACTED_SECRET]');
    }
  }

  text = text.replace(SECRET_PATTERNS[0], '[REDACTED_GOOGLE_KEY]');
  text = text.replace(SECRET_PATTERNS[1], '[REDACTED_API_KEY]');
  text = text.replace(SECRET_PATTERNS[2], '[REDACTED_TOKEN]');
  text = text.replace(SECRET_PATTERNS[3], '$1[REDACTED_BEARER]');
  text = text.replace(SECRET_PATTERNS[4], '$1[REDACTED]');

  return text;
}

function redactObject(value, extraSecrets = [], seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value, extraSecrets);
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item, extraSecrets, seen));
  }

  const sensitiveKeys = new Set([
    'apikey',
    'api_key',
    'geminiapikey',
    'gemini_api_key',
    'password',
    'secret',
    'token',
    'authorization',
    'cookie',
    'privatekey',
    'private_key',
  ]);

  const output = {};
  for (const [k, v] of Object.entries(value)) {
    if (sensitiveKeys.has(k.toLowerCase()) && typeof v === 'string' && v.length > 0) {
      output[k] = '[REDACTED]';
    } else {
      output[k] = redactObject(v, extraSecrets, seen);
    }
  }
  return output;
}

module.exports = {
  redactString,
  redactObject,
};
