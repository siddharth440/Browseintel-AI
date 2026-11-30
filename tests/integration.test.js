const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../backend/server');

async function waitForCondition(fn, { timeoutMs = 30000, intervalMs = 150 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

test('End-to-End Integration: Workflows 1, 2, 3, Kill Switch, Analytics & Exports', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browserintel-int-'));
  const instance = createApp({
    dbPath: path.join(tmpDir, 'test.db'),
    logsDir: path.join(tmpDir, 'logs'),
    rateLimitMax: 2000,
  });

  const server = await new Promise((resolve) => {
    const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  instance.setServerPort(port);
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await instance.shutdown();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. Workflow 1: Autonomous Laptop Research under ₹70,000
  const wf1Res = await fetch(`${baseUrl}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      instruction: 'Research three laptops under ₹70,000 and prepare a comparison report.',
      forceTestMode: true,
    }),
  });
  assert.equal(wf1Res.status, 201);
  const wf1Task = (await wf1Res.json()).task;

  const wf1Done = await waitForCondition(async () => {
    const r = await fetch(`${baseUrl}/api/tasks/${wf1Task.id}`);
    const d = (await r.json()).task;
    return ['Completed', 'Failed', 'Stopped'].includes(d.status) ? d : null;
  });

  assert.equal(wf1Done.status, 'Completed');
  assert.equal(wf1Done.report.verificationStatus, 'VERIFIED');
  const products = wf1Done.report.extractedInformation.products;
  assert.equal(products.length, 3);
  assert.ok(products.every((p) => p.priceInr <= 70000));
  const zenith = products.find((p) => p.name.includes('ZenithBook'));
  assert.ok(zenith);
  assert.equal(zenith.graphics, 'Not available on source page');

  // Verify Markdown & CSV export endpoints
  const mdRes = await fetch(`${baseUrl}/api/tasks/${wf1Task.id}/export?format=markdown`);
  assert.equal(mdRes.status, 200);
  const mdText = await mdRes.text();
  assert.match(mdText, /AeroBook 14/);

  const csvRes = await fetch(`${baseUrl}/api/tasks/${wf1Task.id}/export?format=csv`);
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.match(csvText, /ZenithBook Pro 15/);

  // 2. Workflow 2: Website Information Extraction
  const wf2Res = await fetch(`${baseUrl}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      instruction: `Visit ${baseUrl}/test-lab/info and extract its important information.`,
      forceTestMode: true,
    }),
  });
  const wf2Task = (await wf2Res.json()).task;

  const wf2Done = await waitForCondition(async () => {
    const r = await fetch(`${baseUrl}/api/tasks/${wf2Task.id}`);
    const d = (await r.json()).task;
    return ['Completed', 'Failed', 'Stopped'].includes(d.status) ? d : null;
  });

  assert.equal(wf2Done.status, 'Completed');
  assert.ok(wf2Done.report.extractedInformation.headings.length >= 2);
  assert.ok(wf2Done.report.extractedInformation.links.length >= 2);

  // 3. Workflow 3: Automated Form Assistance with Human Approval Gate
  const wf3Res = await fetch(`${baseUrl}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      instruction: `Open ${baseUrl}/test-lab/form and fill in my provided information: full_name: Priya Nair, email: priya@example.org, company: CyberGrid, role: Lead Engineer, notes: Automated test run`,
      forceTestMode: true,
    }),
  });
  const wf3Task = (await wf3Res.json()).task;

  const wf3Waiting = await waitForCondition(async () => {
    const r = await fetch(`${baseUrl}/api/tasks/${wf3Task.id}`);
    const d = (await r.json()).task;
    return d.status === 'Waiting for approval' ? d : null;
  });

  assert.equal(wf3Waiting.status, 'Waiting for approval');
  assert.ok(wf3Waiting.pendingApproval.filledFieldsPreview.length >= 4);

  const approveRes = await fetch(`${baseUrl}/api/tasks/${wf3Task.id}/approve`, { method: 'POST' });
  assert.equal(approveRes.status, 200);

  const wf3Done = await waitForCondition(async () => {
    const r = await fetch(`${baseUrl}/api/tasks/${wf3Task.id}`);
    const d = (await r.json()).task;
    return ['Completed', 'Failed', 'Stopped'].includes(d.status) ? d : null;
  });

  assert.equal(wf3Done.status, 'Completed');
  assert.match(wf3Done.report.extractedInformation.formSubmissionResult.confirmationText, /Priya Nair/);

  // 4. Emergency Kill Switch during execution
  const killRes = await fetch(`${baseUrl}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      instruction: 'Research three laptops under ₹70,000 and prepare a comparison report.',
      forceTestMode: true,
    }),
  });
  const killTask = (await killRes.json()).task;

  await waitForCondition(async () => {
    const r = await fetch(`${baseUrl}/api/tasks/${killTask.id}`);
    const d = (await r.json()).task;
    return d.status === 'Running' ? d : null;
  });

  const stopRes = await fetch(`${baseUrl}/api/tasks/${killTask.id}/stop`, { method: 'POST' });
  assert.equal(stopRes.status, 200);

  const killDone = await waitForCondition(async () => {
    const r = await fetch(`${baseUrl}/api/tasks/${killTask.id}`);
    const d = (await r.json()).task;
    return ['Completed', 'Failed', 'Stopped'].includes(d.status) ? d : null;
  });
  assert.equal(killDone.status, 'Stopped');
  assert.ok(fs.existsSync(path.join(tmpDir, 'logs', `${killTask.id}.json`)));

  // 5. Real Analytics Check
  const analyticsRes = await fetch(`${baseUrl}/api/analytics`);
  const analytics = await analyticsRes.json();
  assert.equal(analytics.totalTasks, 4);
  assert.equal(analytics.successfulTasks, 3);
  assert.equal(analytics.stoppedTasks, 1);
});
