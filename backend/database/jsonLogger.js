const fs = require('fs');
const path = require('path');
const { config } = require('../config/env');
const { redactObject } = require('../security/redactor');

class JsonExecutionLogger {
  constructor(logsDir = config.executionLogsDir) {
    this.logsDir = logsDir;
    fs.mkdirSync(this.logsDir, { recursive: true });
  }

  getLogFilePath(taskId) {
    const safeId = String(taskId).replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(this.logsDir, `${safeId}.json`);
  }

  writeTaskLog(taskId, logPayload) {
    const filePath = this.getLogFilePath(taskId);
    const sanitized = redactObject(logPayload);
    fs.writeFileSync(filePath, JSON.stringify(sanitized, null, 2), 'utf8');
    return filePath;
  }

  readTaskLog(taskId) {
    const filePath = this.getLogFilePath(taskId);
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }

  pruneOldFiles(retentionDays = 30) {
    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    if (!fs.existsSync(this.logsDir)) return removed;
    for (const file of fs.readdirSync(this.logsDir)) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(this.logsDir, file);
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
        removed += 1;
      }
    }
    return removed;
  }
}

module.exports = { JsonExecutionLogger };
