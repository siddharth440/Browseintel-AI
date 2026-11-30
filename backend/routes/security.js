const express = require('express');
const { analyzeUntrustedContent } = require('../security/promptGuard');
const { validateUrl } = require('../security/urlValidator');
const { TOOL_RISK_MAP } = require('../security/permissions');
const { redactObject } = require('../security/redactor');

function createSecurityRouter({ db, getServerPort }) {
  const router = express.Router();

  router.get('/overview', (req, res) => {
    const limit = Math.min(Number.parseInt(req.query.limit || '100', 10) || 100, 300);
    const settings = db.getSettings();
    const securityEvents = db.getSecurityEvents({ limit });
    const auditLogs = db.getAuditLogs({ limit });

    res.json(
      redactObject({
        policy: {
          allowedDomains: settings.allowedDomains || [],
          allowControlledTestLab: settings.allowControlledTestLab !== false,
          privateIpBlocking: true,
          dnsRebindingProtection: true,
          requireApprovalForHighRisk: settings.requireApprovalForHighRisk !== false,
          requireApprovalForMediumRisk: settings.requireApprovalForMediumRisk === true,
          toolRiskMatrix: TOOL_RISK_MAP,
        },
        securityEvents,
        auditLogs,
      })
    );
  });

  router.post('/analyze-prompt', (req, res) => {
    const { text = '', hiddenText = '' } = req.body || {};
    const analysis = analyzeUntrustedContent(text, { hiddenText });
    res.json(redactObject(analysis));
  });

  router.post('/validate-url', async (req, res) => {
    const { url } = req.body || {};
    const settings = db.getSettings();
    try {
      const result = await validateUrl(url, {
        allowedDomains: settings.allowedDomains || [],
        allowControlledTestLab: settings.allowControlledTestLab !== false,
        serverPort: typeof getServerPort === 'function' ? getServerPort() : 3000,
      });
      res.json({ allowed: true, ...result });
    } catch (err) {
      res.status(403).json({ allowed: false, reason: err.message });
    }
  });

  return router;
}

module.exports = { createSecurityRouter };
