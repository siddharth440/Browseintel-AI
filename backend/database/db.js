const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { config } = require('../config/env');
const { redactObject, redactString } = require('../security/redactor');

class DatabaseManager {
  constructor(dbPath = config.sqliteDbPath) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.seedDefaultSettings();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        instruction TEXT NOT NULL,
        status TEXT NOT NULL,
        workflow_type TEXT,
        current_step INTEGER DEFAULT 0,
        total_steps INTEGER DEFAULT 0,
        active_url TEXT,
        browser_status TEXT DEFAULT 'Closed',
        agent_reasoning TEXT,
        plan_json TEXT,
        report_json TEXT,
        error_message TEXT,
        security_warnings_count INTEGER DEFAULT 0,
        approval_status TEXT DEFAULT 'None',
        pending_approval_json TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        duration_ms INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS execution_steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        step_number INTEGER NOT NULL,
        action TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        tool_args_json TEXT,
        target_domain TEXT,
        status TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        approval_status TEXT DEFAULT 'Auto-Approved',
        observation_json TEXT,
        error_message TEXT,
        duration_ms INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        task_id TEXT,
        action TEXT NOT NULL,
        tool_name TEXT,
        target_domain TEXT,
        risk_level TEXT,
        result TEXT NOT NULL,
        duration_ms INTEGER DEFAULT 0,
        approval_status TEXT DEFAULT 'N/A',
        details_json TEXT
      );

      CREATE TABLE IF NOT EXISTS security_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        task_id TEXT,
        event_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        target TEXT,
        description TEXT NOT NULL,
        details_json TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks(created_at);
      CREATE INDEX IF NOT EXISTS idx_steps_task_id ON execution_steps(task_id);
      CREATE INDEX IF NOT EXISTS idx_audit_task_id ON audit_logs(task_id);
      CREATE INDEX IF NOT EXISTS idx_security_task_id ON security_events(task_id);
    `);
  }

  seedDefaultSettings() {
    const defaults = {
      geminiModel: config.geminiModel,
      maxExecutionSteps: config.maxExecutionSteps,
      taskTimeoutMs: config.taskTimeoutMs,
      stepTimeoutMs: config.stepTimeoutMs,
      maxRetriesPerStep: config.maxRetriesPerStep,
      allowedDomains: config.allowedDomains,
      allowControlledTestLab: config.allowControlledTestLab,
      headlessBrowser: config.headlessBrowser,
      allowFormInteraction: true,
      allowDownloads: false,
      requireApprovalForHighRisk: true,
      requireApprovalForMediumRisk: false,
      logRetentionDays: config.logRetentionDays,
      theme: 'light',
    };

    const existing = this.db.prepare('SELECT key FROM settings').all().map((r) => r.key);
    const insert = this.db.prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)');
    const now = new Date().toISOString();

    for (const [key, val] of Object.entries(defaults)) {
      if (!existing.includes(key)) {
        insert.run(key, JSON.stringify(val), now);
      }
    }
  }

  getSettings() {
    const rows = this.db.prepare('SELECT key, value_json FROM settings').all();
    const out = {};
    for (const row of rows) {
      try {
        out[row.key] = JSON.parse(row.value_json);
      } catch {
        out[row.key] = row.value_json;
      }
    }
    return out;
  }

  updateSettings(partial) {
    const allowedKeys = new Set([
      'geminiModel',
      'maxExecutionSteps',
      'taskTimeoutMs',
      'stepTimeoutMs',
      'maxRetriesPerStep',
      'allowedDomains',
      'allowControlledTestLab',
      'headlessBrowser',
      'allowFormInteraction',
      'allowDownloads',
      'requireApprovalForHighRisk',
      'requireApprovalForMediumRisk',
      'logRetentionDays',
      'theme',
    ]);

    const upsert = this.db.prepare(`
      INSERT INTO settings (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `);
    const now = new Date().toISOString();

    for (const [k, v] of Object.entries(partial)) {
      if (allowedKeys.has(k)) {
        upsert.run(k, JSON.stringify(v), now);
      }
    }
    return this.getSettings();
  }

  createTask(task) {
    const stmt = this.db.prepare(`
      INSERT INTO tasks (
        id, instruction, status, workflow_type, current_step, total_steps,
        active_url, browser_status, agent_reasoning, plan_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      task.id,
      redactString(task.instruction),
      task.status || 'Idle',
      task.workflowType || 'general',
      task.currentStep || 0,
      task.totalSteps || 0,
      task.activeUrl || null,
      task.browserStatus || 'Closed',
      task.agentReasoning || null,
      task.plan ? JSON.stringify(redactObject(task.plan)) : null,
      task.createdAt || new Date().toISOString()
    );
    return this.getTask(task.id);
  }

  updateTask(id, patch) {
    const fieldMap = {
      status: 'status',
      workflowType: 'workflow_type',
      currentStep: 'current_step',
      totalSteps: 'total_steps',
      activeUrl: 'active_url',
      browserStatus: 'browser_status',
      agentReasoning: 'agent_reasoning',
      errorMessage: 'error_message',
      securityWarningsCount: 'security_warnings_count',
      approvalStatus: 'approval_status',
      startedAt: 'started_at',
      completedAt: 'completed_at',
      durationMs: 'duration_ms',
    };

    const sets = [];
    const values = [];

    for (const [prop, col] of Object.entries(fieldMap)) {
      if (Object.prototype.hasOwnProperty.call(patch, prop)) {
        sets.push(`${col} = ?`);
        let val = patch[prop];
        if (typeof val === 'string') val = redactString(val);
        values.push(val);
      }
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'plan')) {
      sets.push('plan_json = ?');
      values.push(patch.plan ? JSON.stringify(redactObject(patch.plan)) : null);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'report')) {
      sets.push('report_json = ?');
      values.push(patch.report ? JSON.stringify(redactObject(patch.report)) : null);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'pendingApproval')) {
      sets.push('pending_approval_json = ?');
      values.push(patch.pendingApproval ? JSON.stringify(redactObject(patch.pendingApproval)) : null);
    }

    if (sets.length === 0) return this.getTask(id);

    values.push(id);
    this.db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    return this.getTask(id);
  }

  hydrateTask(row) {
    if (!row) return null;
    return {
      id: row.id,
      instruction: row.instruction,
      status: row.status,
      workflowType: row.workflow_type,
      currentStep: row.current_step,
      totalSteps: row.total_steps,
      activeUrl: row.active_url,
      browserStatus: row.browser_status,
      agentReasoning: row.agent_reasoning,
      plan: row.plan_json ? JSON.parse(row.plan_json) : null,
      report: row.report_json ? JSON.parse(row.report_json) : null,
      errorMessage: row.error_message,
      securityWarningsCount: row.security_warnings_count || 0,
      approvalStatus: row.approval_status,
      pendingApproval: row.pending_approval_json ? JSON.parse(row.pending_approval_json) : null,
      createdAt: row.created_at,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      durationMs: row.duration_ms || 0,
    };
  }

  getTask(id) {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    return this.hydrateTask(row);
  }

  getTaskWithDetails(id) {
    const task = this.getTask(id);
    if (!task) return null;
    const steps = this.getStepsForTask(id);
    const securityEvents = this.getSecurityEvents({ taskId: id, limit: 100 });
    const auditLogs = this.getAuditLogs({ taskId: id, limit: 200 });
    return { ...task, steps, securityEvents, auditLogs };
  }

  listTasks({ status, limit = 50, offset = 0 } = {}) {
    let sql = 'SELECT * FROM tasks';
    const params = [];
    if (status) {
      sql += ' WHERE status = ?';
      params.push(status);
    }
    sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);
    return this.db.prepare(sql).all(...params).map((r) => this.hydrateTask(r));
  }

  addStep(step) {
    const stmt = this.db.prepare(`
      INSERT INTO execution_steps (
        task_id, step_number, action, tool_name, tool_args_json, target_domain,
        status, risk_level, approval_status, observation_json, error_message, duration_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(
      step.taskId,
      step.stepNumber,
      redactString(step.action),
      step.toolName,
      step.toolArgs ? JSON.stringify(redactObject(step.toolArgs)) : null,
      step.targetDomain || null,
      step.status,
      step.riskLevel || 'LOW',
      step.approvalStatus || 'Auto-Approved',
      step.observation ? JSON.stringify(redactObject(step.observation)) : null,
      step.errorMessage ? redactString(step.errorMessage) : null,
      step.durationMs || 0,
      step.createdAt || new Date().toISOString()
    );
    return info.lastInsertRowid;
  }

  getStepsForTask(taskId) {
    const rows = this.db
      .prepare('SELECT * FROM execution_steps WHERE task_id = ? ORDER BY step_number ASC, id ASC')
      .all(taskId);
    return rows.map((r) => ({
      id: r.id,
      taskId: r.task_id,
      stepNumber: r.step_number,
      action: r.action,
      toolName: r.tool_name,
      toolArgs: r.tool_args_json ? JSON.parse(r.tool_args_json) : null,
      targetDomain: r.target_domain,
      status: r.status,
      riskLevel: r.risk_level,
      approvalStatus: r.approval_status,
      observation: r.observation_json ? JSON.parse(r.observation_json) : null,
      errorMessage: r.error_message,
      durationMs: r.duration_ms,
      createdAt: r.created_at,
    }));
  }

  addAuditLog(entry) {
    this.db
      .prepare(
        `INSERT INTO audit_logs (
          timestamp, task_id, action, tool_name, target_domain, risk_level,
          result, duration_ms, approval_status, details_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.timestamp || new Date().toISOString(),
        entry.taskId || null,
        redactString(entry.action),
        entry.toolName || null,
        entry.targetDomain || null,
        entry.riskLevel || 'LOW',
        redactString(entry.result),
        entry.durationMs || 0,
        entry.approvalStatus || 'N/A',
        entry.details ? JSON.stringify(redactObject(entry.details)) : null
      );
  }

  getAuditLogs({ taskId, limit = 100 } = {}) {
    let sql = 'SELECT * FROM audit_logs';
    const params = [];
    if (taskId) {
      sql += ' WHERE task_id = ?';
      params.push(taskId);
    }
    sql += ' ORDER BY id DESC LIMIT ?';
    params.push(limit);
    return this.db.prepare(sql).all(...params).map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      taskId: r.task_id,
      action: r.action,
      toolName: r.tool_name,
      targetDomain: r.target_domain,
      riskLevel: r.risk_level,
      result: r.result,
      durationMs: r.duration_ms,
      approvalStatus: r.approval_status,
      details: r.details_json ? JSON.parse(r.details_json) : null,
    }));
  }

  addSecurityEvent(event) {
    this.db
      .prepare(
        `INSERT INTO security_events (
          timestamp, task_id, event_type, severity, target, description, details_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.timestamp || new Date().toISOString(),
        event.taskId || null,
        event.eventType,
        event.severity || 'MEDIUM',
        event.target ? redactString(event.target) : null,
        redactString(event.description),
        event.details ? JSON.stringify(redactObject(event.details)) : null
      );
  }

  getSecurityEvents({ taskId, limit = 100 } = {}) {
    let sql = 'SELECT * FROM security_events';
    const params = [];
    if (taskId) {
      sql += ' WHERE task_id = ?';
      params.push(taskId);
    }
    sql += ' ORDER BY id DESC LIMIT ?';
    params.push(limit);
    return this.db.prepare(sql).all(...params).map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      taskId: r.task_id,
      eventType: r.event_type,
      severity: r.severity,
      target: r.target,
      description: r.description,
      details: r.details_json ? JSON.parse(r.details_json) : null,
    }));
  }

  getAnalyticsSummary() {
    const totals = this.db
      .prepare(
        `SELECT
          COUNT(*) as totalTasks,
          SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) as successfulTasks,
          SUM(CASE WHEN status = 'Failed' THEN 1 ELSE 0 END) as failedTasks,
          SUM(CASE WHEN status = 'Stopped' THEN 1 ELSE 0 END) as stoppedTasks,
          SUM(CASE WHEN status = 'Waiting for approval' THEN 1 ELSE 0 END) as waitingApprovalTasks,
          SUM(CASE WHEN status IN ('Planning', 'Running', 'Verifying') THEN 1 ELSE 0 END) as activeTasks,
          AVG(CASE WHEN duration_ms > 0 THEN duration_ms ELSE NULL END) as avgDurationMs,
          SUM(security_warnings_count) as totalSecurityWarnings
        FROM tasks`
      )
      .get();

    const byWorkflow = this.db
      .prepare(
        `SELECT COALESCE(workflow_type, 'general') as workflowType, COUNT(*) as count,
         SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) as completed
         FROM tasks GROUP BY COALESCE(workflow_type, 'general')`
      )
      .all();

    const byTool = this.db
      .prepare(
        `SELECT tool_name as toolName, COUNT(*) as count,
         SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) as successCount,
         AVG(duration_ms) as avgDurationMs
         FROM execution_steps GROUP BY tool_name ORDER BY count DESC`
      )
      .all();

    const securitySummary = this.db
      .prepare(
        `SELECT event_type as eventType, severity, COUNT(*) as count
         FROM security_events GROUP BY event_type, severity ORDER BY count DESC`
      )
      .all();

    const recentTasks = this.listTasks({ limit: 10 });

    return {
      totalTasks: totals.totalTasks || 0,
      successfulTasks: totals.successfulTasks || 0,
      failedTasks: totals.failedTasks || 0,
      stoppedTasks: totals.stoppedTasks || 0,
      waitingApprovalTasks: totals.waitingApprovalTasks || 0,
      activeTasks: totals.activeTasks || 0,
      avgDurationMs: Math.round(totals.avgDurationMs || 0),
      totalSecurityWarnings: totals.totalSecurityWarnings || 0,
      byWorkflow,
      byTool,
      securitySummary,
      recentTasks,
    };
  }

  pruneOldLogs(retentionDays = 30) {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const deletedAudit = this.db.prepare('DELETE FROM audit_logs WHERE timestamp < ?').run(cutoff).changes;
    const deletedSec = this.db.prepare('DELETE FROM security_events WHERE timestamp < ?').run(cutoff).changes;
    return { deletedAudit, deletedSec, cutoff };
  }

  close() {
    this.db.close();
  }
}

module.exports = { DatabaseManager };
