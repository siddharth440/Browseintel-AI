const { GoogleGenAI } = require('@google/genai');
const { config, hasLiveGeminiKey } = require('../config/env');
const { TOOL_SCHEMAS } = require('../browser/tools');
const { AIProviderError } = require('../utils/errors');

function extractJsonObject(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new AIProviderError('Empty response from AI model while expecting JSON.');
  }
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Attempt recovery from markdown fenced JSON blocks
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        // Fall through
      }
    }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      } catch (err) {
        throw new AIProviderError(`Malformed JSON from AI model: ${err.message}`);
      }
    }
    throw new AIProviderError('AI model returned non-JSON output.');
  }
}

async function withRetry(fn, { maxRetries = 2, baseDelayMs = 400 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const status = err?.status || err?.statusCode || 0;
      const msg = String(err?.message || '');
      const retryable = status === 429 || status >= 500 || /rate|timeout|temporarily|ECONNRESET/i.test(msg);
      if (!retryable || attempt === maxRetries) break;
      await new Promise((r) => setTimeout(r, baseDelayMs * (attempt + 1)));
    }
  }
  throw lastError;
}

class GeminiClient {
  constructor() {
    this.client = hasLiveGeminiKey() ? new GoogleGenAI({ apiKey: config.geminiApiKey }) : null;
  }

  isLiveMode(forceTestMode = false) {
    return !forceTestMode && Boolean(this.client && hasLiveGeminiKey());
  }

  getStatus() {
    return {
      configured: hasLiveGeminiKey(),
      mode: hasLiveGeminiKey() ? 'gemini-live' : 'controlled-test-mode',
      defaultModel: config.geminiModel,
    };
  }

  async generateStructuredJson({ systemInstruction, prompt, model, forceTestMode = false }) {
    if (!this.isLiveMode(forceTestMode)) {
      throw new AIProviderError('Gemini API key is not configured; live generation unavailable.');
    }

    const targetModel = model || config.geminiModel;
    return withRetry(async () => {
      const response = await this.client.models.generateContent({
        model: targetModel,
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      });
      const text = response?.text || '';
      return extractJsonObject(text);
    });
  }

  async selectToolWithFunctionCalling({ systemInstruction, prompt, model, forceTestMode = false }) {
    if (!this.isLiveMode(forceTestMode)) {
      throw new AIProviderError('Gemini API key is not configured; live tool calling unavailable.');
    }

    const targetModel = model || config.geminiModel;
    return withRetry(async () => {
      const response = await this.client.models.generateContent({
        model: targetModel,
        contents: prompt,
        config: {
          systemInstruction,
          temperature: 0.1,
          tools: [{ functionDeclarations: TOOL_SCHEMAS }],
        },
      });

      const functionCalls = response?.functionCalls || [];
      if (functionCalls.length > 0) {
        const fc = functionCalls[0];
        return {
          type: 'tool_call',
          toolName: fc.name,
          args: fc.args || {},
          reasoning: response?.text || `Selected tool ${fc.name}`,
        };
      }

      const rawText = (response?.text || '').trim();
      if (rawText.startsWith('{')) {
        const parsed = extractJsonObject(rawText);
        if (parsed.done) {
          return { type: 'complete', summary: parsed.summary || 'Objective completed.', reasoning: parsed.reasoning || '' };
        }
        if (parsed.toolName) {
          return {
            type: 'tool_call',
            toolName: parsed.toolName,
            args: parsed.args || {},
            reasoning: parsed.reasoning || '',
          };
        }
      }

      return {
        type: 'complete',
        summary: rawText || 'Model indicated completion.',
        reasoning: rawText,
      };
    });
  }
}

module.exports = {
  GeminiClient,
  extractJsonObject,
  withRetry,
};
