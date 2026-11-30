const { redactObject } = require('../security/redactor');

function buildExecutionReport({
  task,
  steps,
  extractedItems = [],
  sourceUrls = [],
  headings = [],
  links = [],
  formSubmissionResult = null,
  securityEvents = [],
  verification = {},
}) {
  const completedSteps = steps.filter((s) => s.status === 'Completed');
  const failedSteps = steps.filter((s) => s.status === 'Failed' || s.status === 'Blocked');
  const uniqueUrls = [...new Set(sourceUrls.filter(Boolean))];

  let summary = '';
  if (task.status === 'Stopped') {
    summary = `Execution was stopped by the emergency kill switch after ${completedSteps.length} completed step(s).`;
  } else if (task.status === 'Failed') {
    summary = `Task failed: ${task.errorMessage || 'Unrecoverable execution error encountered.'}`;
  } else if (task.workflowType === 'research_comparison') {
    summary = `Completed autonomous research across ${uniqueUrls.length} source page(s). Evaluated ${extractedItems.length} product(s) from verified DOM observations.`;
  } else if (task.workflowType === 'form_assistance') {
    summary = formSubmissionResult
      ? `Form fields mapped, previewed, human-approved, and submitted on ${formSubmissionResult.currentUrl}.`
      : `Form fields inspected and populated with preview generated.`;
  } else {
    summary = `Visited ${uniqueUrls.length} permitted URL(s), extracted ${headings.length} heading(s) and ${links.length} link(s), and verified page observations.`;
  }

  return redactObject({
    taskId: task.id,
    originalRequest: task.instruction,
    workflowType: task.workflowType,
    status: task.status,
    executionSummary: summary,
    verificationStatus: verification.passed ? 'VERIFIED' : verification.status || 'UNVERIFIED',
    verificationNotes: verification.notes || [],
    durationMs: task.durationMs || 0,
    generatedAt: new Date().toISOString(),
    sourceUrls: uniqueUrls,
    completedSteps: completedSteps.map((s) => ({
      stepNumber: s.stepNumber,
      action: s.action,
      toolName: s.toolName,
      targetDomain: s.targetDomain,
      riskLevel: s.riskLevel,
      approvalStatus: s.approvalStatus,
      durationMs: s.durationMs,
    })),
    errorsAndWarnings: [
      ...failedSteps.map((s) => ({
        type: 'STEP_ERROR',
        stepNumber: s.stepNumber,
        message: s.errorMessage,
      })),
      ...securityEvents.map((e) => ({
        type: 'SECURITY_EVENT',
        severity: e.severity,
        eventType: e.eventType,
        message: e.description,
      })),
    ],
    extractedInformation: {
      products: extractedItems,
      headings,
      links: links.slice(0, 30),
      formSubmissionResult,
    },
  });
}

function exportReportAsMarkdown(report) {
  const lines = [
    `# BROWSERINTEL AI — Execution Report`,
    ``,
    `- **Task ID:** \`${report.taskId}\``,
    `- **Status:** ${report.status}`,
    `- **Verification:** ${report.verificationStatus}`,
    `- **Duration:** ${report.durationMs} ms`,
    `- **Generated At:** ${report.generatedAt}`,
    ``,
    `## Original User Request`,
    `> ${report.originalRequest}`,
    ``,
    `## Execution Summary`,
    `${report.executionSummary}`,
    ``,
  ];

  if (report.verificationNotes && report.verificationNotes.length > 0) {
    lines.push(`## Verification Checks`);
    for (const note of report.verificationNotes) {
      lines.push(`- ${note}`);
    }
    lines.push('');
  }

  const products = report.extractedInformation?.products || [];
  if (products.length > 0) {
    lines.push(`## Product Comparison (Verified From Source Pages)`);
    lines.push(`| Model | Price (INR) | Processor | RAM | Storage | Display | Graphics | Availability | Source URL |`);
    lines.push(`|---|---:|---|---|---|---|---|---|---|`);
    for (const p of products) {
      lines.push(
        `| ${p.name || 'Not available'} | ${p.priceDisplay || 'Not available'} | ${p.processor || 'Not available'} | ${p.ram || 'Not available'} | ${p.storage || 'Not available'} | ${p.display || 'Not available'} | ${p.graphics || 'Not available'} | ${p.availability || 'Not available'} | ${p.sourceUrl || 'N/A'} |`
      );
    }
    lines.push('');
  }

  const headings = report.extractedInformation?.headings || [];
  if (headings.length > 0) {
    lines.push(`## Extracted Headings`);
    for (const h of headings) {
      lines.push(`- **${h.tag?.toUpperCase() || 'H'}**: ${h.text}`);
    }
    lines.push('');
  }

  const links = report.extractedInformation?.links || [];
  if (links.length > 0) {
    lines.push(`## Useful Links`);
    for (const l of links.slice(0, 20)) {
      lines.push(`- [${l.text || l.href}](${l.href})`);
    }
    lines.push('');
  }

  if (report.extractedInformation?.formSubmissionResult) {
    const f = report.extractedInformation.formSubmissionResult;
    lines.push(`## Form Submission Verification`);
    lines.push(`- **Final URL:** ${f.currentUrl}`);
    lines.push(`- **Confirmation:** ${f.confirmationText || 'Submitted'}`);
    lines.push('');
  }

  lines.push(`## Source URLs`);
  for (const url of report.sourceUrls || []) {
    lines.push(`- ${url}`);
  }
  lines.push('');

  lines.push(`## Completed Steps (${(report.completedSteps || []).length})`);
  for (const s of report.completedSteps || []) {
    lines.push(`${s.stepNumber}. **${s.action}** (\`${s.toolName}\` · ${s.riskLevel} · ${s.approvalStatus} · ${s.durationMs}ms)`);
  }
  lines.push('');

  if ((report.errorsAndWarnings || []).length > 0) {
    lines.push(`## Errors & Security Warnings`);
    for (const w of report.errorsAndWarnings) {
      lines.push(`- **[${w.severity || w.type}]** ${w.message}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function exportReportAsCsv(report) {
  const escapeCsv = (val) => {
    const s = String(val === null || val === undefined ? '' : val);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };

  const products = report.extractedInformation?.products || [];
  if (products.length > 0) {
    const headers = ['Name', 'PriceINR', 'Processor', 'RAM', 'Storage', 'Display', 'Graphics', 'Availability', 'SourceURL'];
    const rows = products.map((p) =>
      [
        p.name || 'Not available',
        p.priceInr ?? 'Not available',
        p.processor || 'Not available',
        p.ram || 'Not available',
        p.storage || 'Not available',
        p.display || 'Not available',
        p.graphics || 'Not available',
        p.availability || 'Not available',
        p.sourceUrl || '',
      ]
        .map(escapeCsv)
        .join(',')
    );
    return [headers.join(','), ...rows].join('\n');
  }

  // Fallback CSV of execution steps
  const headers = ['StepNumber', 'Action', 'ToolName', 'TargetDomain', 'RiskLevel', 'ApprovalStatus', 'DurationMs'];
  const rows = (report.completedSteps || []).map((s) =>
    [s.stepNumber, s.action, s.toolName, s.targetDomain || '', s.riskLevel, s.approvalStatus, s.durationMs]
      .map(escapeCsv)
      .join(',')
  );
  return [headers.join(','), ...rows].join('\n');
}

module.exports = {
  buildExecutionReport,
  exportReportAsMarkdown,
  exportReportAsCsv,
};
