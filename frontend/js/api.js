const ApiClient = {
  async request(path, options = {}) {
    const res = await fetch(path, {
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...options,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      const msg = (data && data.error) || `Request failed with status ${res.status}`;
      throw new Error(msg);
    }
    return data;
  },

  getHealth() {
    return this.request('/api/health');
  },

  getAnalytics() {
    return this.request('/api/analytics');
  },

  listTasks(status = '') {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    return this.request(`/api/tasks${q}`);
  },

  getTask(id) {
    return this.request(`/api/tasks/${encodeURIComponent(id)}`);
  },

  createTask(instruction, forceTestMode = false) {
    return this.request('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ instruction, forceTestMode }),
    });
  },

  stopTask(id) {
    return this.request(`/api/tasks/${encodeURIComponent(id)}/stop`, { method: 'POST' });
  },

  stopAllTasks() {
    return this.request('/api/tasks/stop-all', { method: 'POST' });
  },

  approveTask(id) {
    return this.request(`/api/tasks/${encodeURIComponent(id)}/approve`, { method: 'POST' });
  },

  rejectTask(id) {
    return this.request(`/api/tasks/${encodeURIComponent(id)}/reject`, { method: 'POST' });
  },

  getSecurityOverview() {
    return this.request('/api/security/overview');
  },

  analyzePrompt(text, hiddenText = '') {
    return this.request('/api/security/analyze-prompt', {
      method: 'POST',
      body: JSON.stringify({ text, hiddenText }),
    });
  },

  validateUrl(url) {
    return this.request('/api/security/validate-url', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
  },

  getSettings() {
    return this.request('/api/settings');
  },

  updateSettings(payload) {
    return this.request('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  pruneLogs() {
    return this.request('/api/settings/prune-logs', { method: 'POST' });
  },
};
