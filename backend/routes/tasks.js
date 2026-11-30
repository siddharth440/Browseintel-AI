const express = require('express');
const { exportReportAsMarkdown, exportReportAsCsv } = require('../agent/reportGenerator');
const { redactObject } = require('../security/redactor');

function createTasksRouter({ db, orchestrator }) {
  const router = express.Router();

  // SSE live stream for execution monitoring
  router.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const taskIdFilter = req.query.taskId || null;

    const sendEvent = (evt) => {
      if (taskIdFilter && evt.taskId !== taskIdFilter) return;
      res.write(`data: ${JSON.stringify(redactObject(evt))}\n\n`);
    };

    orchestrator.on('event', sendEvent);
    const keepAlive = setInterval(() => {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      orchestrator.off('event', sendEvent);
    });
  });

  router.get('/', (req, res) => {
    const limit = Math.min(Number.parseInt(req.query.limit || '50', 10) || 50, 200);
    const offset = Math.max(Number.parseInt(req.query.offset || '0', 10) || 0, 0);
    const status = req.query.status ? String(req.query.status) : undefined;
    const tasks = db.listTasks({ status, limit, offset });
    res.json({ tasks: redactObject(tasks) });
  });

  router.post('/', async (req, res, next) => {
    try {
      const { instruction, forceTestMode } = req.body || {};
      const task = await orchestrator.startTask(instruction, {
        forceTestMode: Boolean(forceTestMode),
      });
      res.status(201).json({ task: redactObject(task) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/stop-all', async (_req, res, next) => {
    try {
      const result = await orchestrator.stopAllActiveTasks();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', (req, res) => {
    const task = db.getTaskWithDetails(req.params.id);
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json({ task: redactObject(task) });
  });

  router.post('/:id/stop', async (req, res, next) => {
    try {
      const result = await orchestrator.stopTask(req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/approve', (req, res, next) => {
    try {
      const result = orchestrator.resolveApproval(req.params.id, true);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/reject', (req, res, next) => {
    try {
      const result = orchestrator.resolveApproval(req.params.id, false);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/export', (req, res) => {
    const task = db.getTask(req.params.id);
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    if (!task.report) {
      return res.status(400).json({ error: 'Report is not yet available for this task.' });
    }

    const format = String(req.query.format || 'json').toLowerCase();
    const safeId = task.id.replace(/[^a-zA-Z0-9_-]/g, '');

    if (format === 'markdown' || format === 'md') {
      const md = exportReportAsMarkdown(task.report);
      res.setHeader('Content-Disposition', `attachment; filename="${safeId}_report.md"`);
      return res.type('text/markdown').send(md);
    }

    if (format === 'csv') {
      const csv = exportReportAsCsv(task.report);
      res.setHeader('Content-Disposition', `attachment; filename="${safeId}_report.csv"`);
      return res.type('text/csv').send(csv);
    }

    res.setHeader('Content-Disposition', `attachment; filename="${safeId}_report.json"`);
    return res.json(redactObject(task.report));
  });

  return router;
}

module.exports = { createTasksRouter };
