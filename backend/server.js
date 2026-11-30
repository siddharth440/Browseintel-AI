const path = require('path');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { config } = require('./config/env');
const { DatabaseManager } = require('./database/db');
const { JsonExecutionLogger } = require('./database/jsonLogger');
const { BrowserManager } = require('./browser/browserManager');
const { GeminiClient } = require('./ai/geminiClient');
const { AgentOrchestrator } = require('./agent/orchestrator');
const { createTasksRouter } = require('./routes/tasks');
const { createAnalyticsRouter } = require('./routes/analytics');
const { createSecurityRouter } = require('./routes/security');
const { createSettingsRouter } = require('./routes/settings');
const { createTestLabRouter } = require('./routes/testLab');
const { redactString } = require('./security/redactor');
const { AppError } = require('./utils/errors');

function createApp(options = {}) {
  const dbPath = options.dbPath || config.sqliteDbPath;
  const logsDir = options.logsDir || config.executionLogsDir;
  const serverPort = options.port || config.port;

  const db = new DatabaseManager(dbPath);
  const jsonLogger = new JsonExecutionLogger(logsDir);
  const browserManager = new BrowserManager();
  const geminiClient = new GeminiClient();
  const orchestrator = new AgentOrchestrator({
    db,
    jsonLogger,
    browserManager,
    geminiClient,
    serverPort,
  });

  const app = express();

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
        },
      },
    })
  );

  app.use(express.json({ limit: '512kb' }));

  const apiLimiter = rateLimit({
    windowMs: config.rateLimitWindowMs,
    max: options.rateLimitMax || config.rateLimitMaxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.path === '/tasks/stream',
    message: { error: 'Rate limit exceeded. Please slow down requests.' },
  });
  app.use('/api', apiLimiter);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'BROWSERINTEL AI',
      gemini: geminiClient.getStatus(),
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/tasks', createTasksRouter({ db, orchestrator }));
  app.use('/api/analytics', createAnalyticsRouter({ db }));
  app.use('/api/security', createSecurityRouter({ db, getServerPort: () => orchestrator.serverPort }));
  app.use('/api/settings', createSettingsRouter({ db, jsonLogger, geminiClient }));

  // Controlled demonstration & adversarial Test Lab
  app.use('/test-lab', (req, res, next) => {
    const settings = db.getSettings();
    if (settings.allowControlledTestLab === false) {
      return res.status(403).json({ error: 'Controlled Test Lab is disabled in Settings.' });
    }
    return next();
  }, createTestLabRouter());

  // Serve screenshots safely (filenames validated)
  app.get('/api/screenshots/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename).replace(/[^a-zA-Z0-9._-]/g, '');
    const fullPath = path.join(config.screenshotsDir, safeName);
    res.sendFile(fullPath, (err) => {
      if (err) res.status(404).json({ error: 'Screenshot not found' });
    });
  });

  // Frontend static assets
  const frontendDir = path.resolve(__dirname, '../frontend');
  app.use(express.static(frontendDir));

  app.get(/^\/(?!api|test-lab).*/, (_req, res) => {
    res.sendFile(path.join(frontendDir, 'index.html'));
  });

  // Centralized error handler with secret redaction
  app.use((err, _req, res, _next) => {
    const status = err instanceof AppError ? err.statusCode : 500;
    const message = redactString(err?.message || 'Internal server error');
    res.status(status).json({
      error: message,
      code: err?.code || 'INTERNAL_ERROR',
    });
  });

  return {
    app,
    db,
    jsonLogger,
    browserManager,
    geminiClient,
    orchestrator,
    setServerPort(actualPort) {
      orchestrator.serverPort = actualPort;
    },
    async shutdown() {
      await orchestrator.stopAllActiveTasks().catch(() => {});
      await browserManager.closeAll().catch(() => {});
      db.close();
    },
  };
}

if (require.main === module) {
  const instance = createApp();
  const server = instance.app.listen(config.port, () => {
    const addr = server.address();
    instance.setServerPort(addr.port);
    console.log(`BROWSERINTEL AI listening on http://127.0.0.1:${addr.port}`);
  });

  const gracefulShutdown = async () => {
    await instance.shutdown();
    server.closeAllConnections?.();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);
}

module.exports = { createApp };
