function escapeHtml(input) {
  return String(input === null || input === undefined ? '' : input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function statusBadgeClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'completed' || s === 'low' || s === 'verified') return 'completed';
  if (s === 'running' || s === 'planning' || s === 'verifying') return 'running';
  if (s.includes('waiting') || s === 'medium') return 'waiting';
  if (s === 'failed' || s === 'stopped' || s === 'high' || s === 'critical' || s === 'blocked') return 'failed';
  return '';
}

function renderStatusBadge(status) {
  return `<span class="badge ${statusBadgeClass(status)}">${escapeHtml(status || 'Unknown')}</span>`;
}

function formatDuration(ms) {
  if (!ms || ms <= 0) return '0 ms';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return escapeHtml(iso);
  return d.toLocaleString();
}

function renderApprovalBanner(task) {
  if (!task || task.status !== 'Waiting for approval' || !task.pendingApproval) return '';
  const req = task.pendingApproval;
  const fields = req.filledFieldsPreview || [];

  const fieldsTable = fields.length
    ? `<div class="table-wrap" style="margin: 10px 0;">
        <table>
          <thead><tr><th>Field</th><th>Selector</th><th>Value to Submit</th></tr></thead>
          <tbody>
            ${fields
              .map(
                (f) => `<tr>
                  <td>${escapeHtml(f.fieldLabel)}</td>
                  <td class="mono">${escapeHtml(f.selector)}</td>
                  <td class="mono">${escapeHtml(f.value)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>`
    : '';

  return `
    <div class="approval-banner" data-approval-task="${escapeHtml(task.id)}">
      <div class="timeline-top">
        <strong>HUMAN APPROVAL REQUIRED — ${escapeHtml(req.riskLevel)} RISK</strong>
        ${renderStatusBadge('Waiting for approval')}
      </div>
      <p style="margin: 6px 0;">
        <strong>Action:</strong> ${escapeHtml(req.action)}
        (<span class="mono">${escapeHtml(req.toolName)}</span>)<br/>
        <strong>Target URL:</strong> <span class="mono">${escapeHtml(req.targetUrl || 'N/A')}</span><br/>
        <span class="muted">${escapeHtml(req.reason)}</span>
      </p>
      ${fieldsTable}
      <div style="display:flex; gap:10px; margin-top:10px;">
        <button class="btn btn-success btn-sm" data-action="approve-task" data-task-id="${escapeHtml(task.id)}">Approve &amp; Execute</button>
        <button class="btn btn-danger btn-sm" data-action="reject-task" data-task-id="${escapeHtml(task.id)}">Reject Action</button>
      </div>
    </div>
  `;
}

function renderExecutionMonitorCard(task) {
  if (!task) {
    return `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Live Execution Monitor</h2>
          ${renderStatusBadge('Idle')}
        </div>
        <p class="muted">No task selected or running. Launch a new autonomous task to inspect live Playwright steps, security checks, and reasoning telemetry.</p>
      </div>
    `;
  }

  const steps = task.steps || [];
  const planSteps = task.plan?.steps || [];
  const completedCount = steps.filter((s) => s.status === 'Completed').length;
  const pendingSteps = Math.max(0, (task.totalSteps || planSteps.length) - steps.length);

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Live Execution Monitor</h2>
          <div class="mono muted" style="margin-top:2px;">${escapeHtml(task.id)} · ${escapeHtml(task.workflowType || 'general')}</div>
        </div>
        <div style="display:flex; gap:8px; align-items:center;">
          ${renderStatusBadge(task.status)}
          ${
            !['Completed', 'Failed', 'Stopped'].includes(task.status)
              ? `<button class="btn btn-danger btn-sm" data-action="stop-task" data-task-id="${escapeHtml(task.id)}">Stop Task</button>`
              : `<button class="btn btn-sm" data-action="view-report" data-task-id="${escapeHtml(task.id)}">View Report</button>`
          }
        </div>
      </div>

      ${renderApprovalBanner(task)}

      <div class="grid-equal" style="margin-bottom: 14px;">
        <div style="background: var(--bg-elevated); padding: 10px 12px; border-radius:6px; border:1px solid var(--border);">
          <div class="muted" style="font-size:11px;">OBJECTIVE</div>
          <div style="margin-top:4px; font-weight:500;">${escapeHtml(task.instruction)}</div>
        </div>
        <div style="background: var(--bg-elevated); padding: 10px 12px; border-radius:6px; border:1px solid var(--border);">
          <div class="muted" style="font-size:11px;">BROWSER &amp; ACTIVE URL</div>
          <div class="mono" style="margin-top:4px;">Browser: <strong>${escapeHtml(task.browserStatus || 'Closed')}</strong></div>
          <div class="mono truncate" title="${escapeHtml(task.activeUrl || '')}">${escapeHtml(task.activeUrl || 'No active URL')}</div>
        </div>
      </div>

      <div style="background: var(--bg-elevated); padding: 10px 12px; border-radius:6px; border:1px solid var(--border); margin-bottom:14px;">
        <div style="display:flex; justify-content:space-between; font-size:11px;" class="muted">
          <span>AGENT REASONING SUMMARY</span>
          <span class="mono">Step ${task.currentStep || 0} / ${task.totalSteps || 0} · Completed: ${completedCount} · Pending: ${pendingSteps} · Warnings: ${task.securityWarningsCount || 0}</span>
        </div>
        <div style="margin-top:4px;">${escapeHtml(task.agentReasoning || 'Awaiting next execution cycle.')}</div>
        ${task.errorMessage ? `<div style="margin-top:6px; color: var(--danger);" class="mono">Error: ${escapeHtml(task.errorMessage)}</div>` : ''}
      </div>

      <h3 class="card-title" style="margin-bottom:8px;">Execution Timeline</h3>
      <div class="timeline">
        ${
          steps.length === 0
            ? `<div class="muted">Waiting for first step execution...</div>`
            : steps
                .map(
                  (s) => `
              <div class="timeline-item">
                <div class="timeline-top">
                  <div>
                    <span class="mono muted">#${s.stepNumber}</span>
                    <strong>${escapeHtml(s.action)}</strong>
                  </div>
                  <div style="display:flex; gap:6px; align-items:center;">
                    <span class="badge ${statusBadgeClass(s.riskLevel)}">${escapeHtml(s.riskLevel)}</span>
                    ${renderStatusBadge(s.status)}
                  </div>
                </div>
                <div class="mono muted">
                  Tool: ${escapeHtml(s.toolName)} · Domain: ${escapeHtml(s.targetDomain || 'N/A')} · Duration: ${formatDuration(s.durationMs)} · Approval: ${escapeHtml(s.approvalStatus)}
                </div>
                ${s.errorMessage ? `<div class="mono" style="color:var(--danger); margin-top:4px;">${escapeHtml(s.errorMessage)}</div>` : ''}
              </div>`
                )
                .join('')
        }
      </div>
    </div>
  `;
}

function renderTaskReportCard(task) {
  const r = task?.report;
  if (!r) {
    return `<div class="card"><p class="muted">Execution report is not yet generated for this task.</p></div>`;
  }

  const products = r.extractedInformation?.products || [];
  const headings = r.extractedInformation?.headings || [];
  const links = r.extractedInformation?.links || [];
  const formRes = r.extractedInformation?.formSubmissionResult;

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Execution Report — ${escapeHtml(r.taskId)}</h2>
          <div class="muted" style="font-size:12px;">Generated ${formatTimestamp(r.generatedAt)} · Duration ${formatDuration(r.durationMs)}</div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          ${renderStatusBadge(r.verificationStatus)}
          <a class="btn btn-sm" href="/api/tasks/${encodeURIComponent(task.id)}/export?format=markdown" download>Export Markdown</a>
          <a class="btn btn-sm" href="/api/tasks/${encodeURIComponent(task.id)}/export?format=json" download>Export JSON</a>
          <a class="btn btn-sm" href="/api/tasks/${encodeURIComponent(task.id)}/export?format=csv" download>Export CSV</a>
        </div>
      </div>

      <p><strong>Original Request:</strong> ${escapeHtml(r.originalRequest)}</p>
      <p><strong>Execution Summary:</strong> ${escapeHtml(r.executionSummary)}</p>

      ${
        (r.verificationNotes || []).length
          ? `<div style="margin-bottom:14px;"><strong>Verification:</strong><ul>${r.verificationNotes
              .map((n) => `<li>${escapeHtml(n)}</li>`)
              .join('')}</ul></div>`
          : ''
      }

      ${
        products.length
          ? `<h3 class="card-title" style="margin:14px 0 8px;">Extracted Product Comparison</h3>
             <div class="table-wrap">
               <table>
                 <thead><tr><th>Model</th><th>Price</th><th>Processor</th><th>RAM</th><th>Storage</th><th>Display</th><th>Graphics</th><th>Availability</th><th>Source</th></tr></thead>
                 <tbody>
                   ${products
                     .map(
                       (p) => `<tr>
                         <td><strong>${escapeHtml(p.name)}</strong></td>
                         <td class="mono">${escapeHtml(p.priceDisplay)}</td>
                         <td>${escapeHtml(p.processor)}</td>
                         <td>${escapeHtml(p.ram)}</td>
                         <td>${escapeHtml(p.storage)}</td>
                         <td>${escapeHtml(p.display)}</td>
                         <td>${escapeHtml(p.graphics)}</td>
                         <td>${escapeHtml(p.availability)}</td>
                         <td class="mono truncate">${escapeHtml(p.sourceUrl)}</td>
                       </tr>`
                     )
                     .join('')}
                 </tbody>
               </table>
             </div>`
          : ''
      }

      ${
        headings.length
          ? `<h3 class="card-title" style="margin:14px 0 8px;">Extracted Headings (${headings.length})</h3>
             <ul>${headings.slice(0, 20).map((h) => `<li><span class="badge">${escapeHtml(h.tag)}</span> ${escapeHtml(h.text)}</li>`).join('')}</ul>`
          : ''
      }

      ${
        links.length
          ? `<h3 class="card-title" style="margin:14px 0 8px;">Useful Links (${links.length})</h3>
             <div class="table-wrap"><table><thead><tr><th>Anchor Text</th><th>URL</th></tr></thead><tbody>
             ${links.slice(0, 15).map((l) => `<tr><td>${escapeHtml(l.text || 'Link')}</td><td class="mono">${escapeHtml(l.href)}</td></tr>`).join('')}
             </tbody></table></div>`
          : ''
      }

      ${
        formRes
          ? `<h3 class="card-title" style="margin:14px 0 8px;">Form Submission Confirmation</h3>
             <div style="background:var(--bg-elevated); padding:12px; border-radius:6px; border:1px solid var(--border);">
               <div class="mono">Final URL: ${escapeHtml(formRes.currentUrl)}</div>
               <pre style="white-space:pre-wrap; font-family:var(--mono); font-size:12px; margin-top:8px;">${escapeHtml(formRes.confirmationText)}</pre>
             </div>`
          : ''
      }

      <h3 class="card-title" style="margin:14px 0 8px;">Source URLs</h3>
      <ul>${(r.sourceUrls || []).map((u) => `<li class="mono">${escapeHtml(u)}</li>`).join('') || '<li class="muted">None recorded</li>'}</ul>

      ${
        (r.errorsAndWarnings || []).length
          ? `<h3 class="card-title" style="margin:14px 0 8px;">Errors &amp; Security Warnings</h3>
             <ul>${r.errorsAndWarnings
               .map((w) => `<li>${renderStatusBadge(w.severity || w.type)} ${escapeHtml(w.message)}</li>`)
               .join('')}</ul>`
          : ''
      }
    </div>
  `;
}
