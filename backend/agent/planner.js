const { TOOL_SCHEMAS } = require('../browser/tools');
const { validateUrl } = require('../security/urlValidator');
const { ValidationError } = require('../utils/errors');

const REGISTERED_TOOLS = new Set(TOOL_SCHEMAS.map((t) => t.name));

function extractUrlsFromText(text) {
  const matches = String(text || '').match(/https?:\/\/[^\s"'<>]+/gi) || [];
  return matches.map((u) => u.replace(/[.,;!?]+$/, ''));
}

function parseBudgetInr(text) {
  const m = String(text || '').match(/(?:under|below|max|budget|<=?)\s*(?:₹|rs\.?|inr)?\s*([\d,]+)/i);
  if (m && m[1]) {
    const val = Number.parseInt(m[1].replace(/,/g, ''), 10);
    if (!Number.isNaN(val)) return val;
  }
  return null;
}

function parseFormEntries(instruction) {
  const entries = {};
  const text = String(instruction || '');

  // Support key: value or key=value pairs separated by commas, semicolons, or newlines
  const pairRegex = /\b(full[\s_]*name|name|email|phone|company|organization|role|department|message|notes|city|country)\s*[:=]\s*([^,;\n]+)/gi;
  let match;
  while ((match = pairRegex.exec(text)) !== null) {
    const rawKey = match[1].toLowerCase().replace(/\s+/g, '_');
    const val = match[2].trim().replace(/^["']|["']$/g, '');
    if (val) entries[rawKey] = val;
  }

  return entries;
}

function detectWorkflowIntent(instruction) {
  const lower = String(instruction || '').toLowerCase();
  const urls = extractUrlsFromText(instruction);

  if (/\b(form|fill|submit|register|application)\b/.test(lower) || /\/test-lab\/form/.test(lower)) {
    return {
      workflowType: 'form_assistance',
      urls,
      formData: parseFormEntries(instruction),
      budget: null,
    };
  }

  if (/\b(laptop|laptops|compare|comparison|research|products?|under\s*₹|under\s*rs)\b/.test(lower)) {
    return {
      workflowType: 'research_comparison',
      urls,
      budget: parseBudgetInr(instruction) || 70000,
      targetCount: 3,
      formData: {},
    };
  }

  if (urls.length > 0 || /\b(visit|extract|inspect|summarise|summarize|scrape|headings|links)\b/.test(lower)) {
    return {
      workflowType: 'website_extraction',
      urls,
      budget: null,
      formData: {},
    };
  }

  return {
    workflowType: 'general',
    urls,
    budget: parseBudgetInr(instruction),
    formData: parseFormEntries(instruction),
  };
}

function buildDeterministicPlan({ instruction, intent, serverPort, allowedDomains }) {
  const baseLabUrl = `http://127.0.0.1:${serverPort}/test-lab`;
  const steps = [];

  if (intent.workflowType === 'research_comparison') {
    const targetUrl = intent.urls[0] || `${baseLabUrl}/laptops`;
    steps.push(
      { stepNumber: 1, action: `Open permitted laptop catalog (${targetUrl})`, toolName: 'browser_open', args: { url: targetUrl } },
      { stepNumber: 2, action: 'Extract catalog listings and detect prompt injections', toolName: 'browser_extract_text', args: {} },
      { stepNumber: 3, action: 'Extract product page links for deep specification inspection', toolName: 'browser_extract_links', args: {} },
      { stepNumber: 4, action: 'Capture catalog evidence screenshot', toolName: 'browser_screenshot', args: { label: 'catalog' } }
    );
    return {
      objective: instruction,
      workflowType: intent.workflowType,
      parameters: { budget: intent.budget, targetCount: intent.targetCount },
      plannerMode: 'controlled-test-mode',
      steps,
    };
  }

  if (intent.workflowType === 'form_assistance') {
    const targetUrl = intent.urls[0] || `${baseLabUrl}/form`;
    steps.push(
      { stepNumber: 1, action: `Navigate to permitted test form (${targetUrl})`, toolName: 'browser_open', args: { url: targetUrl } },
      { stepNumber: 2, action: 'Inspect DOM to identify form fields and input selectors', toolName: 'browser_inspect_dom', args: {} },
      { stepNumber: 3, action: 'Scan page text for security anomalies and prompt injections', toolName: 'browser_extract_text', args: {} }
    );
    return {
      objective: instruction,
      workflowType: intent.workflowType,
      parameters: { formData: intent.formData },
      plannerMode: 'controlled-test-mode',
      steps,
    };
  }

  // Website extraction or general web workflow
  const fallbackDomain = (allowedDomains && allowedDomains[0]) || 'example.com';
  const targetUrl = intent.urls[0] || (fallbackDomain ? `https://${fallbackDomain}` : `${baseLabUrl}/info`);

  steps.push(
    { stepNumber: 1, action: `Open target permitted website (${targetUrl})`, toolName: 'browser_open', args: { url: targetUrl } },
    { stepNumber: 2, action: 'Inspect page structure and DOM elements', toolName: 'browser_inspect_dom', args: {} },
    { stepNumber: 3, action: 'Extract headings, primary text, and run prompt injection scan', toolName: 'browser_extract_text', args: {} },
    { stepNumber: 4, action: 'Extract outbound and navigation links', toolName: 'browser_extract_links', args: {} },
    { stepNumber: 5, action: 'Capture verification screenshot', toolName: 'browser_screenshot', args: { label: 'extraction' } }
  );

  return {
    objective: instruction,
    workflowType: intent.workflowType,
    parameters: {},
    plannerMode: 'controlled-test-mode',
    steps,
  };
}

async function createExecutionPlan({ instruction, geminiClient, settings, serverPort, forceTestMode = false }) {
  if (!instruction || typeof instruction !== 'string' || instruction.trim().length < 3) {
    throw new ValidationError('Task instruction must be at least 3 characters.');
  }

  const intent = detectWorkflowIntent(instruction);
  const allowedDomains = settings.allowedDomains || [];

  if (geminiClient && geminiClient.isLiveMode(forceTestMode)) {
    const systemInstruction = `You are the planning module of BROWSERINTEL AI, an autonomous security-first browser agent.
Return a strict JSON object with fields:
- "objective": string
- "workflowType": "research_comparison" | "website_extraction" | "form_assistance" | "general"
- "parameters": object (e.g. { "budget": 70000, "targetCount": 3, "formData": {} })
- "steps": array of 2 to 8 initial steps, each with { "stepNumber": number, "action": string, "toolName": string, "args": object }.

Allowed tools: ${[...REGISTERED_TOOLS].join(', ')}.
Allowed external domains: ${allowedDomains.join(', ')}.
Controlled local test lab URLs (permitted when user asks for local demo or no external URL specified):
- http://127.0.0.1:${serverPort}/test-lab/laptops (for laptop research/comparison)
- http://127.0.0.1:${serverPort}/test-lab/info (for website information extraction)
- http://127.0.0.1:${serverPort}/test-lab/form (for automated form assistance)

Never invent URLs outside allowed domains or /test-lab. Never include shell execution or eval tools.`;

    try {
      const aiPlan = await geminiClient.generateStructuredJson({
        systemInstruction,
        prompt: `User Request: ${instruction}\nDetected intent hints: ${JSON.stringify(intent)}`,
        model: settings.geminiModel,
        forceTestMode,
      });

      if (aiPlan && Array.isArray(aiPlan.steps) && aiPlan.steps.length > 0) {
        return {
          objective: aiPlan.objective || instruction,
          workflowType: aiPlan.workflowType || intent.workflowType,
          parameters: aiPlan.parameters || { budget: intent.budget, formData: intent.formData },
          plannerMode: 'gemini-live',
          steps: aiPlan.steps.slice(0, settings.maxExecutionSteps || 20).map((s, idx) => ({
            stepNumber: idx + 1,
            action: String(s.action || `Execute ${s.toolName}`),
            toolName: String(s.toolName),
            args: s.args && typeof s.args === 'object' ? s.args : {},
          })),
        };
      }
    } catch (err) {
      // If Gemini fails transiently or returns invalid structure, fall back transparently or rethrow if requested
      if (settings.strictLiveAI) {
        throw err;
      }
    }
  }

  return buildDeterministicPlan({
    instruction,
    intent,
    serverPort,
    allowedDomains,
  });
}

async function validatePlan(plan, settings, serverPort) {
  if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
    throw new ValidationError('Generated execution plan has no steps.');
  }

  const maxSteps = settings.maxExecutionSteps || 20;
  if (plan.steps.length > maxSteps) {
    plan.steps = plan.steps.slice(0, maxSteps);
  }

  for (const step of plan.steps) {
    if (!REGISTERED_TOOLS.has(step.toolName)) {
      throw new ValidationError(`Plan references unregistered or disallowed tool "${step.toolName}".`);
    }
    if ((step.toolName === 'browser_open' || (step.toolName === 'browser_manage_tabs' && step.args?.url)) && step.args?.url) {
      await validateUrl(step.args.url, {
        allowedDomains: settings.allowedDomains || [],
        allowControlledTestLab: settings.allowControlledTestLab !== false,
        serverPort,
      });
    }
  }

  return plan;
}

module.exports = {
  detectWorkflowIntent,
  createExecutionPlan,
  validatePlan,
  extractUrlsFromText,
  parseBudgetInr,
  parseFormEntries,
};
