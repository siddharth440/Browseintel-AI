const express = require('express');
const { ValidationError } = require('../utils/errors');

function createSettingsRouter({ db, jsonLogger, geminiClient }) {
  const router = express.Router();

  router.get('/', (_req, res) => {
    const settings = db.getSettings();
    const geminiStatus = geminiClient.getStatus();
    res.json({
      settings,
      geminiStatus,
    });
  });

  router.put('/', (req, res, next) => {
    try {
      const body = req.body || {};
      const patch = {};

      if (body.geminiModel !== undefined) {
        patch.geminiModel = String(body.geminiModel).trim();
      }
      if (body.maxExecutionSteps !== undefined) {
        const val = Number.parseInt(body.maxExecutionSteps, 10);
        if (Number.isNaN(val) || val < 1 || val > 50) {
          throw new ValidationError('maxExecutionSteps must be between 1 and 50.');
        }
        patch.maxExecutionSteps = val;
      }
      if (body.taskTimeoutMs !== undefined) {
        const val = Number.parseInt(body.taskTimeoutMs, 10);
        if (Number.isNaN(val) || val < 5000 || val > 600000) {
          throw new ValidationError('taskTimeoutMs must be between 5000 and 600000.');
        }
        patch.taskTimeoutMs = val;
      }
      if (body.stepTimeoutMs !== undefined) {
        const val = Number.parseInt(body.stepTimeoutMs, 10);
        if (Number.isNaN(val) || val < 1000 || val > 120000) {
          throw new ValidationError('stepTimeoutMs must be between 1000 and 120000.');
        }
        patch.stepTimeoutMs = val;
      }
      if (body.maxRetriesPerStep !== undefined) {
        const val = Number.parseInt(body.maxRetriesPerStep, 10);
        if (Number.isNaN(val) || val < 0 || val > 5) {
          throw new ValidationError('maxRetriesPerStep must be between 0 and 5.');
        }
        patch.maxRetriesPerStep = val;
      }
      if (body.allowedDomains !== undefined) {
        const domains = Array.isArray(body.allowedDomains)
          ? body.allowedDomains
          : String(body.allowedDomains).split(',');
        patch.allowedDomains = domains
          .map((d) => String(d).trim().toLowerCase())
          .filter(Boolean);
      }
      if (body.allowControlledTestLab !== undefined) {
        patch.allowControlledTestLab = Boolean(body.allowControlledTestLab);
      }
      if (body.headlessBrowser !== undefined) {
        patch.headlessBrowser = Boolean(body.headlessBrowser);
      }
      if (body.allowFormInteraction !== undefined) {
        patch.allowFormInteraction = Boolean(body.allowFormInteraction);
      }
      if (body.allowDownloads !== undefined) {
        patch.allowDownloads = Boolean(body.allowDownloads);
      }
      if (body.requireApprovalForHighRisk !== undefined) {
        patch.requireApprovalForHighRisk = Boolean(body.requireApprovalForHighRisk);
      }
      if (body.requireApprovalForMediumRisk !== undefined) {
        patch.requireApprovalForMediumRisk = Boolean(body.requireApprovalForMediumRisk);
      }
      if (body.logRetentionDays !== undefined) {
        const val = Number.parseInt(body.logRetentionDays, 10);
        if (Number.isNaN(val) || val < 1 || val > 365) {
          throw new ValidationError('logRetentionDays must be between 1 and 365.');
        }
        patch.logRetentionDays = val;
      }
      if (body.theme !== undefined && (body.theme === 'dark' || body.theme === 'light')) {
        patch.theme = body.theme;
      }

      const updated = db.updateSettings(patch);
      res.json({ settings: updated, geminiStatus: geminiClient.getStatus() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/prune-logs', (_req, res) => {
    const settings = db.getSettings();
    const days = settings.logRetentionDays || 30;
    const dbRes = db.pruneOldLogs(days);
    const fileRemoved = jsonLogger.pruneOldFiles(days);
    res.json({ ...dbRes, fileRemoved, retentionDays: days });
  });

  return router;
}

module.exports = { createSettingsRouter };
