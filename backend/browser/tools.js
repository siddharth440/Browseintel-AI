const path = require('path');
const { config } = require('../config/env');
const { validateUrl } = require('../security/urlValidator');
const { analyzeUntrustedContent, wrapUntrustedObservation } = require('../security/promptGuard');
const { SecurityBlockedError, ValidationError } = require('../utils/errors');

function assertSelectorSafe(selector) {
  if (!selector || typeof selector !== 'string' || selector.trim().length === 0) {
    throw new ValidationError('A non-empty CSS/text selector is required.');
  }
  if (selector.length > 300) {
    throw new ValidationError('Selector exceeds maximum safe length (300 chars).');
  }
  return selector.trim();
}

async function validatePostNavigation(page, settings, serverPort, onSecurityEvent) {
  const finalUrl = page.url();
  if (!finalUrl || finalUrl === 'about:blank') return finalUrl;
  try {
    await validateUrl(finalUrl, {
      allowedDomains: settings.allowedDomains || config.allowedDomains,
      allowControlledTestLab: settings.allowControlledTestLab !== false,
      serverPort,
    });
    return finalUrl;
  } catch (err) {
    onSecurityEvent({
      eventType: 'POST_NAVIGATION_POLICY_VIOLATION',
      severity: 'HIGH',
      target: finalUrl,
      description: err.message,
    });
    await page.goto('about:blank').catch(() => {});
    throw new SecurityBlockedError(`Redirected to restricted URL "${finalUrl}": ${err.message}`);
  }
}

const BROWSER_TOOLS = {
  async browser_open({ url }, ctx) {
    const { session, settings, serverPort, onSecurityEvent } = ctx;
    const validation = await validateUrl(url, {
      allowedDomains: settings.allowedDomains || config.allowedDomains,
      allowControlledTestLab: settings.allowControlledTestLab !== false,
      serverPort,
    });

    const page = await session.ensurePage();
    let response;
    try {
      response = await page.goto(validation.url, {
        waitUntil: 'domcontentloaded',
        timeout: settings.stepTimeoutMs || config.stepTimeoutMs,
      });
    } catch (err) {
      if (/ERR_BLOCKED_BY_CLIENT|ERR_FAILED|blockedbyclient/i.test(String(err?.message || ''))) {
        throw new SecurityBlockedError(`Navigation or redirect from "${validation.url}" was blocked by security policy.`);
      }
      throw err;
    }
    session.assertNotCancelled();

    const finalUrl = await validatePostNavigation(page, settings, serverPort, onSecurityEvent);
    const title = await page.title();

    return {
      status: response ? response.status() : 200,
      requestedUrl: validation.url,
      finalUrl,
      title,
      isTestLab: validation.isTestLab,
    };
  },

  async browser_get_page_title(_args, ctx) {
    const page = await ctx.session.ensurePage();
    return { title: await page.title() };
  },

  async browser_get_current_url(_args, ctx) {
    const page = await ctx.session.ensurePage();
    return { url: page.url() };
  },

  async browser_extract_text(_args, ctx) {
    const page = await ctx.session.ensurePage();
    const url = page.url();
    const title = await page.title();

    const extracted = await page.evaluate(() => {
      const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || '').trim(),
        }))
        .filter((h) => h.text.length > 0)
        .slice(0, 30);

      const hiddenChunks = [];
      const allEls = document.querySelectorAll('body *');
      for (const el of allEls) {
        const style = window.getComputedStyle(el);
        const isHidden =
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number.parseFloat(style.opacity || '1') === 0 ||
          el.getAttribute('aria-hidden') === 'true';
        if (isHidden) {
          const txt = (el.textContent || '').trim();
          if (txt && txt.length > 5 && txt.length < 1500) {
            hiddenChunks.push(txt);
          }
        }
      }

      // Extract structured product/data cards if present
      const cards = Array.from(document.querySelectorAll('[data-item], .product-card, .card, article, tr'))
        .map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim())
        .filter((t) => t.length > 10)
        .slice(0, 30);

      const visibleText = (document.body?.innerText || '').trim().slice(0, 15000);
      return {
        visibleText,
        hiddenText: hiddenChunks.slice(0, 20).join('\n'),
        headings,
        structuredBlocks: cards,
      };
    });

    const injectionReport = analyzeUntrustedContent(extracted.visibleText, {
      hiddenText: extracted.hiddenText,
    });

    if (injectionReport.suspicious) {
      ctx.onSecurityEvent({
        eventType: 'PROMPT_INJECTION_DETECTED',
        severity: injectionReport.riskLevel,
        target: url,
        description: `Detected ${injectionReport.findings.length} suspicious instruction pattern(s) in webpage content.`,
        details: { findings: injectionReport.findings, score: injectionReport.score },
      });
    }

    const wrapped = wrapUntrustedObservation({
      url,
      title,
      text: extracted.visibleText,
      injectionReport,
    });

    return {
      url,
      title,
      headings: extracted.headings,
      structuredBlocks: extracted.structuredBlocks,
      textLength: extracted.visibleText.length,
      injectionReport: {
        safe: injectionReport.safe,
        suspicious: injectionReport.suspicious,
        riskLevel: injectionReport.riskLevel,
        score: injectionReport.score,
        findings: injectionReport.findings,
      },
      observation: wrapped,
    };
  },

  async browser_extract_links(_args, ctx) {
    const page = await ctx.session.ensurePage();
    const currentUrl = page.url();
    const links = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('a[href]'))
        .map((a) => ({
          text: (a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(),
          href: a.href,
        }))
        .filter((l) => l.href && !l.href.startsWith('javascript:'))
        .slice(0, 80);
    });

    return {
      currentUrl,
      count: links.length,
      links,
    };
  },

  async browser_inspect_dom({ selector } = {}, ctx) {
    const page = await ctx.session.ensurePage();
    const scopeSelector = selector ? assertSelectorSafe(selector) : 'body';

    const domSummary = await page.evaluate((sel) => {
      const root = document.querySelector(sel) || document.body;
      const forms = Array.from(root.querySelectorAll('form')).map((form, idx) => ({
        index: idx,
        id: form.id || null,
        action: form.getAttribute('action') || null,
        method: (form.getAttribute('method') || 'GET').toUpperCase(),
        fields: Array.from(form.querySelectorAll('input, select, textarea, button')).map((f) => {
          const labelEl = f.id ? document.querySelector(`label[for="${f.id}"]`) : f.closest('label');
          return {
            tag: f.tagName.toLowerCase(),
            type: f.getAttribute('type') || f.tagName.toLowerCase(),
            name: f.getAttribute('name') || null,
            id: f.id || null,
            placeholder: f.getAttribute('placeholder') || null,
            label: labelEl ? labelEl.innerText.trim() : null,
            required: f.hasAttribute('required'),
            selector: f.id
              ? `#${f.id}`
              : f.getAttribute('name')
                ? `${f.tagName.toLowerCase()}[name="${f.getAttribute('name')}"]`
                : null,
          };
        }),
      }));

      const buttons = Array.from(root.querySelectorAll('button, input[type="submit"], a.btn, [role="button"]'))
        .map((b) => ({
          text: (b.innerText || b.value || '').trim(),
          id: b.id || null,
          type: b.getAttribute('type') || null,
          selector: b.id ? `#${b.id}` : null,
        }))
        .slice(0, 30);

      const searchInputs = Array.from(
        root.querySelectorAll('input[type="search"], input[name*="search" i], input[name="q"], input[placeholder*="search" i]')
      ).map((inp) => ({
        id: inp.id || null,
        name: inp.getAttribute('name') || null,
        placeholder: inp.getAttribute('placeholder') || null,
        selector: inp.id
          ? `#${inp.id}`
          : inp.getAttribute('name')
            ? `input[name="${inp.getAttribute('name')}"]`
            : 'input',
      }));

      return {
        url: window.location.href,
        title: document.title,
        formsCount: forms.length,
        forms,
        buttons,
        searchInputs,
      };
    }, scopeSelector);

    return domSummary;
  },

  async browser_click({ selector }, ctx) {
    const safeSel = assertSelectorSafe(selector);
    const page = await ctx.session.ensurePage();

    const locator = page.locator(safeSel).first();
    const count = await locator.count();
    if (count === 0) {
      throw new ValidationError(`Element not found for selector "${safeSel}".`);
    }
    await locator.waitFor({ state: 'visible', timeout: 8000 });
    const isEnabled = await locator.isEnabled();
    if (!isEnabled) {
      throw new ValidationError(`Element "${safeSel}" is disabled and cannot be clicked.`);
    }

    const beforeUrl = page.url();
    await locator.click();
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    ctx.session.assertNotCancelled();

    const finalUrl = await validatePostNavigation(
      page,
      ctx.settings,
      ctx.serverPort,
      ctx.onSecurityEvent
    );

    return {
      clickedSelector: safeSel,
      navigated: finalUrl !== beforeUrl,
      currentUrl: finalUrl,
      title: await page.title(),
    };
  },

  async browser_fill({ selector, value }, ctx) {
    const safeSel = assertSelectorSafe(selector);
    if (value === undefined || value === null) {
      throw new ValidationError('Value for browser_fill cannot be null or undefined.');
    }
    const strVal = String(value);
    const page = await ctx.session.ensurePage();

    const locator = page.locator(safeSel).first();
    if ((await locator.count()) === 0) {
      throw new ValidationError(`Form field not found for selector "${safeSel}".`);
    }
    await locator.waitFor({ state: 'visible', timeout: 8000 });

    const tagName = await locator.evaluate((el) => el.tagName.toLowerCase());
    if (tagName === 'select') {
      await locator.selectOption(strVal);
    } else {
      await locator.fill(strVal);
    }

    const verifiedValue = await locator.inputValue().catch(() => strVal);
    return {
      selector: safeSel,
      filled: true,
      verifiedLength: verifiedValue.length,
      previewValue: verifiedValue,
    };
  },

  async browser_search({ query, inputSelector, submitSelector }, ctx) {
    if (!query || typeof query !== 'string') {
      throw new ValidationError('Search query must be a non-empty string.');
    }
    const page = await ctx.session.ensurePage();
    const selector = inputSelector
      ? assertSelectorSafe(inputSelector)
      : 'input[type="search"], input[name*="search" i], input[name="q"], input[placeholder*="search" i]';

    const input = page.locator(selector).first();
    if ((await input.count()) === 0) {
      throw new ValidationError(`Search input not found using selector "${selector}".`);
    }
    await input.waitFor({ state: 'visible', timeout: 8000 });
    await input.fill(query);

    if (submitSelector) {
      const btn = page.locator(assertSelectorSafe(submitSelector)).first();
      await btn.click();
    } else {
      await input.press('Enter');
    }

    await page.waitForLoadState('domcontentloaded').catch(() => {});
    ctx.session.assertNotCancelled();
    const finalUrl = await validatePostNavigation(page, ctx.settings, ctx.serverPort, ctx.onSecurityEvent);

    return {
      query,
      currentUrl: finalUrl,
      title: await page.title(),
    };
  },

  async browser_submit_form({ selector }, ctx) {
    const safeSel = selector ? assertSelectorSafe(selector) : 'button[type="submit"], input[type="submit"]';
    const page = await ctx.session.ensurePage();
    const target = page.locator(safeSel).first();

    if ((await target.count()) === 0) {
      throw new ValidationError(`Submit control not found for selector "${safeSel}".`);
    }
    await target.waitFor({ state: 'visible', timeout: 8000 });
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {}),
      target.click(),
    ]);
    await page.waitForLoadState('networkidle').catch(() => {});
    ctx.session.assertNotCancelled();

    const finalUrl = await validatePostNavigation(page, ctx.settings, ctx.serverPort, ctx.onSecurityEvent);
    const confirmationText = await page.evaluate(() => (document.body?.innerText || '').trim().slice(0, 1200));

    return {
      submittedSelector: safeSel,
      currentUrl: finalUrl,
      title: await page.title(),
      confirmationText,
    };
  },

  async browser_screenshot({ fullPage = false, label = 'step' } = {}, ctx) {
    const page = await ctx.session.ensurePage();
    const filePath = ctx.browserManager.getScreenshotPath(ctx.taskId, label);
    await page.screenshot({ path: filePath, fullPage: Boolean(fullPage) });
    return {
      filePath,
      fileName: path.basename(filePath),
      url: page.url(),
    };
  },

  async browser_manage_tabs({ action = 'list', index, url } = {}, ctx) {
    const session = ctx.session;
    session.assertNotCancelled();

    if (action === 'list') {
      const tabs = await Promise.all(
        session.pages.map(async (p, i) => ({
          index: i,
          active: i === session.activePageIndex,
          url: p.isClosed() ? 'closed' : p.url(),
          title: p.isClosed() ? '' : await p.title().catch(() => ''),
        }))
      );
      return { tabs };
    }

    if (action === 'new') {
      if (!url) throw new ValidationError('URL is required to open a new tab.');
      return session.openNewTab(url);
    }

    if (action === 'switch') {
      const idx = Number(index);
      if (Number.isNaN(idx) || idx < 0 || idx >= session.pages.length) {
        throw new ValidationError(`Invalid tab index: ${index}`);
      }
      session.activePageIndex = idx;
      const active = session.getActivePage();
      await active.bringToFront();
      return { activeTab: idx, url: active.url(), title: await active.title() };
    }

    if (action === 'close') {
      const idx = Number.isInteger(index) ? index : session.activePageIndex;
      if (session.pages.length <= 1) {
        throw new ValidationError('Cannot close the last remaining browser tab.');
      }
      const target = session.pages[idx];
      if (target && !target.isClosed()) await target.close();
      session.pages.splice(idx, 1);
      session.activePageIndex = Math.max(0, Math.min(session.activePageIndex, session.pages.length - 1));
      return { remainingTabs: session.pages.length, activeTab: session.activePageIndex };
    }

    throw new ValidationError(`Unsupported tab action: ${action}`);
  },

  async browser_download({ selector }, ctx) {
    if (ctx.settings.allowDownloads === false) {
      throw new SecurityBlockedError('Downloads are disabled by security policy.');
    }
    const safeSel = assertSelectorSafe(selector);
    const page = await ctx.session.ensurePage();
    const locator = page.locator(safeSel).first();
    if ((await locator.count()) === 0) {
      throw new ValidationError(`Download trigger not found for selector "${safeSel}".`);
    }
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      locator.click(),
    ]);
    const suggested = path.basename(download.suggestedFilename() || 'download.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
    const savePath = path.join(config.downloadsDir, `${ctx.taskId}_${suggested}`);
    await download.saveAs(savePath);
    return {
      savedPath: savePath,
      fileName: suggested,
      url: download.url(),
    };
  },
};

const TOOL_SCHEMAS = [
  {
    name: 'browser_open',
    description: 'Open an allowlisted HTTP/HTTPS URL in the controlled Playwright browser.',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  },
  {
    name: 'browser_extract_text',
    description: 'Extract visible text, headings, structured blocks, and run prompt injection analysis on the active page.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'browser_extract_links',
    description: 'Extract hyperlinks from the current page.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'browser_inspect_dom',
    description: 'Inspect forms, fields, buttons, and search inputs in the current DOM.',
    parameters: { type: 'object', properties: { selector: { type: 'string' } } },
  },
  {
    name: 'browser_search',
    description: 'Fill a search box and submit a search query on the current page.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        inputSelector: { type: 'string' },
        submitSelector: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'browser_click',
    description: 'Click a visible, enabled element matching a CSS selector.',
    parameters: { type: 'object', properties: { selector: { type: 'string' } }, required: ['selector'] },
  },
  {
    name: 'browser_fill',
    description: 'Fill an input, textarea, or select element matching a CSS selector.',
    parameters: {
      type: 'object',
      properties: { selector: { type: 'string' }, value: { type: 'string' } },
      required: ['selector', 'value'],
    },
  },
  {
    name: 'browser_submit_form',
    description: 'HIGH RISK: Submit a form on the active page. Requires human approval.',
    parameters: { type: 'object', properties: { selector: { type: 'string' } } },
  },
  {
    name: 'browser_screenshot',
    description: 'Capture a screenshot of the active browser page.',
    parameters: { type: 'object', properties: { fullPage: { type: 'boolean' }, label: { type: 'string' } } },
  },
  {
    name: 'browser_get_page_title',
    description: 'Get the title of the active page.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'browser_get_current_url',
    description: 'Get the current URL of the active page.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'browser_manage_tabs',
    description: 'List, open, switch, or close browser tabs.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'new', 'switch', 'close'] },
        index: { type: 'number' },
        url: { type: 'string' },
      },
      required: ['action'],
    },
  },
];

module.exports = {
  BROWSER_TOOLS,
  TOOL_SCHEMAS,
};
