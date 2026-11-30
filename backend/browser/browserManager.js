const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { config } = require('../config/env');
const { validateUrl } = require('../security/urlValidator');
const { CancelledError, SecurityBlockedError } = require('../utils/errors');

class BrowserSession {
  constructor({ taskId, settings, serverPort, onSecurityEvent, abortController }) {
    this.taskId = taskId;
    this.settings = settings || {};
    this.serverPort = serverPort || config.port;
    this.onSecurityEvent = onSecurityEvent || (() => {});
    this.abortController = abortController || new AbortController();
    this.browser = null;
    this.context = null;
    this.pages = [];
    this.activePageIndex = 0;
    this.closed = false;
  }

  assertNotCancelled() {
    if (this.closed || this.abortController.signal.aborted) {
      throw new CancelledError('Browser session cancelled by kill switch.');
    }
  }

  async launch() {
    this.assertNotCancelled();
    if (this.browser) return;

    const headless = this.settings.headlessBrowser !== undefined
      ? Boolean(this.settings.headlessBrowser)
      : config.headlessBrowser;

    const launchOptions = {
      headless,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    };

    let launchedBrowser = null;
    try {
      launchedBrowser = await chromium.launch(launchOptions);
    } catch (primaryErr) {
      // Fallback to system Edge or Chrome if bundled Playwright chromium is absent
      const channels = ['msedge', 'chrome'];
      for (const channel of channels) {
        try {
          launchedBrowser = await chromium.launch({ ...launchOptions, channel });
          break;
        } catch {
          // Try next channel
        }
      }
      if (!launchedBrowser) {
        throw new Error(`Failed to launch Chromium/Edge/Chrome: ${primaryErr.message}`);
      }
    }

    // If kill switch fired while chromium.launch() was spawning, close the process immediately
    if (this.closed || this.abortController.signal.aborted) {
      await launchedBrowser.close().catch(() => {});
      try {
        const proc = launchedBrowser.process?.();
        if (proc && !proc.killed) proc.kill('SIGKILL');
      } catch {}
      throw new CancelledError('Browser session cancelled during launch.');
    }

    this.browser = launchedBrowser;

    this.context = await this.browser.newContext({
      viewport: { width: 1366, height: 840 },
      acceptDownloads: Boolean(this.settings.allowDownloads),
      userAgent: 'BROWSERINTEL-AI/1.0 Autonomous-Security-Browser',
    });

    if (this.closed || this.abortController.signal.aborted) {
      await this.close();
      throw new CancelledError('Browser session cancelled during context creation.');
    }

    // Enforce URL allowlist, DNS rebinding & anti-redirect SSRF guard on every navigation request
    await this.context.route('**/*', async (route) => {
      const request = route.request();
      if (this.closed || this.abortController.signal.aborted) {
        return route.abort('aborted').catch(() => {});
      }

      if (request.isNavigationRequest() && request.frame() === this.getActivePage()?.mainFrame()) {
        const targetUrl = request.url();
        const valOpts = {
          allowedDomains: this.settings.allowedDomains || config.allowedDomains,
          allowControlledTestLab: this.settings.allowControlledTestLab !== false,
          serverPort: this.serverPort,
        };

        try {
          await validateUrl(targetUrl, valOpts);
          const apiRes = await route.fetch({ maxRedirects: 0 });
          const status = apiRes.status();
          const location = apiRes.headers()['location'];
          if (status >= 300 && status < 400 && location) {
            const redirectTarget = new URL(location, targetUrl).toString();
            await validateUrl(redirectTarget, valOpts);
          }
          return route.fulfill({ response: apiRes }).catch(() => {});
        } catch (err) {
          this.onSecurityEvent({
            eventType: 'RESTRICTED_NAVIGATION_OR_REDIRECT',
            severity: 'HIGH',
            target: targetUrl,
            description: `Blocked navigation/redirect: ${err.message}`,
          });
          return route.abort('blockedbyclient').catch(() => {});
        }
      }
      return route.continue().catch(() => {});
    });

    const page = await this.context.newPage();
    if (this.closed || this.abortController.signal.aborted) {
      await this.close();
      throw new CancelledError('Browser session cancelled during page creation.');
    }
    page.setDefaultTimeout(this.settings.stepTimeoutMs || config.stepTimeoutMs);
    this.pages = [page];
    this.activePageIndex = 0;

    // Abort immediately if kill switch triggers while a browser operation is in flight
    this.abortController.signal.addEventListener(
      'abort',
      () => {
        this.close().catch(() => {});
      },
      { once: true }
    );
  }

  getActivePage() {
    if (!this.pages.length) return null;
    return this.pages[this.activePageIndex] || this.pages[0];
  }

  async ensurePage() {
    this.assertNotCancelled();
    if (!this.browser) {
      await this.launch();
    }
    this.assertNotCancelled();
    const page = this.getActivePage();
    if (!page || page.isClosed()) {
      const fresh = await this.context.newPage();
      fresh.setDefaultTimeout(this.settings.stepTimeoutMs || config.stepTimeoutMs);
      this.pages.push(fresh);
      this.activePageIndex = this.pages.length - 1;
      return fresh;
    }
    return page;
  }

  async openNewTab(url) {
    this.assertNotCancelled();
    if (!this.browser) await this.launch();
    const validation = await validateUrl(url, {
      allowedDomains: this.settings.allowedDomains || config.allowedDomains,
      allowControlledTestLab: this.settings.allowControlledTestLab !== false,
      serverPort: this.serverPort,
    });
    const page = await this.context.newPage();
    page.setDefaultTimeout(this.settings.stepTimeoutMs || config.stepTimeoutMs);
    this.pages.push(page);
    this.activePageIndex = this.pages.length - 1;
    await page.goto(validation.url, { waitUntil: 'domcontentloaded' });
    return { tabIndex: this.activePageIndex, url: page.url(), title: await page.title() };
  }

  async close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closePromise = (async () => {
      try {
        if (this.context) {
          await this.context.unrouteAll?.({ behavior: 'ignoreErrors' }).catch(() => {});
          let t1;
          await Promise.race([
            this.context.close(),
            new Promise((resolve) => {
              t1 = setTimeout(resolve, 1500);
              t1.unref?.();
            }),
          ]);
          if (t1) clearTimeout(t1);
        }
      } catch {
        // Ignore close errors during forced teardown
      }
      try {
        if (this.browser) {
          let t2;
          await Promise.race([
            this.browser.close(),
            new Promise((resolve) => {
              t2 = setTimeout(resolve, 1500);
              t2.unref?.();
            }),
          ]);
          if (t2) clearTimeout(t2);
          try {
            const proc = this.browser.process?.();
            if (proc && !proc.killed) proc.kill('SIGKILL');
          } catch {
            // Ignore if process already exited
          }
        }
      } catch {
        // Ignore close errors
      }
      this.pages = [];
      this.context = null;
      this.browser = null;
    })();
    return this.closePromise;
  }
}

class BrowserManager {
  constructor() {
    this.sessions = new Map();
    fs.mkdirSync(config.screenshotsDir, { recursive: true });
    fs.mkdirSync(config.downloadsDir, { recursive: true });
  }

  createSession({ taskId, settings, serverPort, onSecurityEvent, abortController }) {
    const session = new BrowserSession({
      taskId,
      settings,
      serverPort,
      onSecurityEvent,
      abortController,
    });
    this.sessions.set(taskId, session);
    return session;
  }

  getSession(taskId) {
    return this.sessions.get(taskId) || null;
  }

  async closeSession(taskId) {
    const session = this.sessions.get(taskId);
    if (session) {
      await session.close();
      this.sessions.delete(taskId);
    }
  }

  async closeAll() {
    const tasks = [...this.sessions.keys()];
    await Promise.all(tasks.map((id) => this.closeSession(id)));
  }

  getScreenshotPath(taskId, label = 'capture') {
    const safeTask = String(taskId).replace(/[^a-zA-Z0-9_-]/g, '');
    const safeLabel = String(label).replace(/[^a-zA-Z0-9_-]/g, '');
    const fileName = `${safeTask}_${Date.now()}_${safeLabel}.png`;
    return path.join(config.screenshotsDir, fileName);
  }
}

module.exports = {
  BrowserSession,
  BrowserManager,
  SecurityBlockedError,
};
