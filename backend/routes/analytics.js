const express = require('express');
const { redactObject } = require('../security/redactor');

function createAnalyticsRouter({ db }) {
  const router = express.Router();

  router.get('/', (_req, res) => {
    const summary = db.getAnalyticsSummary();
    res.json(redactObject(summary));
  });

  return router;
}

module.exports = { createAnalyticsRouter };
