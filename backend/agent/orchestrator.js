const crypto = require('crypto');
const { EventEmitter } = require('events');
const { AGENT_STATUSES, transitionState, isTerminalStatus } = require('./stateMachine');
const { createExecutionPlan, validatePlan, detectWorkflowIntent } = require('./planner');
const { buildExecutionReport } = require('./reportGenerator');
const { BROWSER_TOOLS } = require('../browser/tools');
const { evaluatePermission } = require('../security/permissions');
const { redactObject, redactString } = require('../security/redactor');
const {
  CancelledError,
  SecurityBlockedError,
  StepTimeoutError,
  ValidationError,
} = require('../utils/errors');

function extractHostnameSafe(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function parseLaptopProductFromObservation(observationData, url) {
  const text = observationData?.observation?.dataPayload?.text || '';
  const title = observationData?.title || '';
  const headings = observationData?.headings || [];
  const name = headings.find((h) => h.tag === 'h1')?.text || title.split('|')[0].trim() || 'Unknown Product';

  const priceMatch = text.match(/Price\s*:\s*₹\s*([\d,]+)/i) || text.match(/₹\s*([\d,]+)/);
  const priceInr = priceMatch ? Number.parseInt(priceMatch[1].replace(/,/g, ''), 10) : null;
  const priceDisplay = priceInr !== null ? `₹${priceInr.toLocaleString('en-IN')}` : 'Not available on source page';

  const grabField = (label) => {
    const re = new RegExp(`${label}\\s*:\\s*([^\\n]+)`, 'i');
    const m = text.match(re);
    return m && m[1] ? m[1].trim() : 'Not available on source page';
  };

  return {
    name,
    priceInr,
    priceDisplay,
    processor: grabField('Processor'),
    ram: grabField('RAM'),
    storage: grabField('Storage'),
    display: grabField('Display'),
    graphics: grabField('Graphics'),
    availability: grabField('Availability'),
    sourceUrl: url,
  };
}

function matchFormFieldsToData(formFields, userData) {
  const mappings = [];
  const entries = Object.entries(userData || {});
  if (entries.length === 0) return mappings;

  for (const field of formFields || []) {
    if (!field.selector || field.tag === 'button' || field.type === 'submit' || field.type === 'hidden') {
      continue;
    }
    const haystack = `${field.name || ''} ${field.id || ''} ${field.label || ''} ${field.placeholder || ''}`.toLowerCase();

    for (const [key, value] of entries) {
      const normalizedKey = key.toLowerCase().replace(/_/g, ' ');
      const keyTokens = normalizedKey.split(/\s+/);
      const matched =
        haystack.includes(normalizedKey) ||
        keyTokens.every((t) => haystack.includes(t)) ||
        (key === 'name' && /\b(full.?name|your.?name|applicant)\b/.test(haystack)) ||
        (key === 'full_name' && /\bname\b/.test(haystack)) ||
        (key === 'notes' && /\b(message|comment|notes|purpose|description)\b/.test(haystack));

      if (matched) {
        mappings.push({
          fieldLabel: field.label || field.name || field.id || field.selector,
          selector: field.selector,
          value: String(value),
        });
        break;
      }
    }
  }
  return mappings;
}

class AgentOrchestrator extends EventEmitter {
  constructor({ db, jsonLogger, browserManager, geminiClient, serverPort }) {
    super();
    this.db = db;
    this.jsonLogger = jsonLogger;
    this.browserManager = browserManager;
    this.geminiClient = geminiClient;
    this.serverPort = serverPort;
    this.runningContexts = new Map();
  }

  emitTaskEvent(taskId, eventType, payload = {}) {
    const event = {
      type: eventType,
      taskId,
      timestamp: new Date().toISOString(),
      ...redactObject(payload),
    };
    this.emit('event', event);
    this.emit(`task:${taskId}`, event);
  }

  async startTask(instruction, options = {}) {
    if (!instruction || typeof instruction !== 'string' || instruction.trim().length < 3) {
      throw new ValidationError('Please provide a clear natural-language task instruction (at least 3 characters).');
    }

    const taskId = `task_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const intent = detectWorkflowIntent(instruction);

    const task = this.db.createTask({
      id: taskId,
      instruction: instruction.trim(),
      status: AGENT_STATUSES.IDLE,
      workflowType: intent.workflowType,
      browserStatus: 'Closed',
      agentReasoning: 'Task queued for intent analysis and planning.',
    });

    this.emitTaskEvent(taskId, 'task:created', { task });

    // Run autonomously in background so API responds immediately with taskId
    setImmediate(() => {
      this.executeTask(taskId, options).catch(() => {});
    });

    return task;
  }

  async executeTask(taskId, options = {}) {
    const settings = this.db.getSettings();
    const abortController = new AbortController();
    const startTime = Date.now();
    const taskTimeoutMs = options.taskTimeoutMs || settings.taskTimeoutMs || 180000;
    const stepTimeoutMs = options.stepTimeoutMs || settings.stepTimeoutMs || 30000;
    const maxExecutionSteps = options.maxExecutionSteps || settings.maxExecutionSteps || 20;
    const maxRetriesPerStep = options.maxRetriesPerStep ?? settings.maxRetriesPerStep ?? 2;

    const runtime = {
      taskId,
      abortController,
      cancelled: false,
      approvalResolver: null,
      status: AGENT_STATUSES.IDLE,
      filledPreview: [],
    };
    this.runningContexts.set(taskId, runtime);

    const timeoutTimer = setTimeout(() => {
      runtime.cancelled = true;
      abortController.abort();
    }, taskTimeoutMs);
    timeoutTimer.unref?.();

    const updateStatus = (nextStatus, extra = {}) => {
      runtime.status = transitionState(runtime.status, nextStatus);
      const updated = this.db.updateTask(taskId, { status: runtime.status, ...extra });
      this.emitTaskEvent(taskId, 'task:updated', { task: updated });
      return updated;
    };

    const recordSecurityEvent = (evt) => {
      const fullEvt = { taskId, ...evt };
      this.db.addSecurityEvent(fullEvt);
      const current = this.db.getTask(taskId);
      this.db.updateTask(taskId, {
        securityWarningsCount: (current?.securityWarningsCount || 0) + 1,
      });
      this.emitTaskEvent(taskId, 'security:warning', fullEvt);
    };

    const session = this.browserManager.createSession({
      taskId,
      settings,
      serverPort: options.serverPort || this.serverPort,
      onSecurityEvent: recordSecurityEvent,
      abortController,
    });

    const collected = {
      sourceUrls: [],
      headings: [],
      links: [],
      extractedProducts: [],
      formSubmissionResult: null,
      lastObservation: null,
      discoveredProductLinks: [],
      formInspected: false,
      formSubmitQueued: false,
      dynamicProductPagesQueued: false,
    };

    try {
      const task = this.db.getTask(taskId);
      updateStatus(AGENT_STATUSES.PLANNING, {
        startedAt: new Date().toISOString(),
        agentReasoning: 'Understanding intent and generating a validated execution plan...',
      });

      const rawPlan = await createExecutionPlan({
        instruction: task.instruction,
        geminiClient: this.geminiClient,
        settings,
        serverPort: options.serverPort || this.serverPort,
        forceTestMode: Boolean(options.forceTestMode),
      });

      const plan = await validatePlan(rawPlan, settings, options.serverPort || this.serverPort);
      const stepQueue = [...plan.steps];

      updateStatus(AGENT_STATUSES.RUNNING, {
        workflowType: plan.workflowType,
        plan,
        totalSteps: stepQueue.length,
        browserStatus: 'Launching',
        agentReasoning: `Plan validated (${plan.plannerMode}): ${stepQueue.length} initial steps scheduled.`,
      });

      await session.launch();
      this.db.updateTask(taskId, { browserStatus: 'Active' });

      let stepCounter = 0;

      while (stepQueue.length > 0) {
        if (runtime.cancelled || abortController.signal.aborted) {
          throw new CancelledError('Execution stopped by emergency kill switch or timeout.');
        }

        if (stepCounter >= maxExecutionSteps) {
          recordSecurityEvent({
            eventType: 'LOOP_PREVENTION_TRIGGERED',
            severity: 'MEDIUM',
            target: taskId,
            description: `Reached maximum allowed execution steps (${maxExecutionSteps}). Stopping to prevent infinite loop.`,
          });
          break;
        }

        const stepDef = stepQueue.shift();
        stepCounter += 1;

        this.db.updateTask(taskId, {
          currentStep: stepCounter,
          totalSteps: Math.max(stepCounter + stepQueue.length, plan.steps.length),
          agentReasoning: stepDef.action,
        });

        this.emitTaskEvent(taskId, 'step:started', {
          stepNumber: stepCounter,
          action: stepDef.action,
          toolName: stepDef.toolName,
          args: stepDef.args,
        });

        // 1. Permission Check & Human Approval Gate
        const perm = evaluatePermission(stepDef.toolName, stepDef.args, settings);
        const currentUrl = session.getActivePage()?.url() || stepDef.args?.url || '';
        const targetDomain = extractHostnameSafe(stepDef.args?.url || currentUrl);

        if (!perm.allowed) {
          recordSecurityEvent({
            eventType: 'PERMISSION_DENIED',
            severity: 'HIGH',
            target: stepDef.toolName,
            description: perm.reason,
          });
          throw new SecurityBlockedError(perm.reason);
        }

        let approvalStatus = 'Auto-Approved';
        if (perm.requiresApproval) {
          approvalStatus = 'Pending';
          const approvalRequest = {
            stepNumber: stepCounter,
            toolName: stepDef.toolName,
            action: stepDef.action,
            riskLevel: perm.riskLevel,
            reason: perm.reason,
            targetUrl: currentUrl,
            filledFieldsPreview: runtime.filledPreview,
            requestedAt: new Date().toISOString(),
          };

          updateStatus(AGENT_STATUSES.WAITING_FOR_APPROVAL, {
            approvalStatus: 'Waiting',
            pendingApproval: approvalRequest,
            agentReasoning: `Paused for human approval before high-risk action: ${stepDef.toolName}`,
          });

          this.emitTaskEvent(taskId, 'approval:requested', { approvalRequest });

          const decision = await new Promise((resolve) => {
            runtime.approvalResolver = resolve;
          });
          runtime.approvalResolver = null;

          if (runtime.cancelled || abortController.signal.aborted || decision === 'stopped') {
            throw new CancelledError('Stopped while waiting for approval.');
          }

          if (decision !== 'approved') {
            approvalStatus = 'Rejected';
            this.db.addStep({
              taskId,
              stepNumber: stepCounter,
              action: stepDef.action,
              toolName: stepDef.toolName,
              toolArgs: stepDef.args,
              targetDomain,
              status: 'Blocked',
              riskLevel: perm.riskLevel,
              approvalStatus: 'Rejected',
              errorMessage: 'Human operator rejected high-risk action.',
              durationMs: 0,
            });
            this.db.addAuditLog({
              taskId,
              action: stepDef.action,
              toolName: stepDef.toolName,
              targetDomain,
              riskLevel: perm.riskLevel,
              result: 'REJECTED_BY_OPERATOR',
              durationMs: 0,
              approvalStatus: 'Rejected',
            });
            updateStatus(AGENT_STATUSES.RUNNING, {
              approvalStatus: 'Rejected',
              pendingApproval: null,
              agentReasoning: 'High-risk action rejected by operator. Skipping submission safely.',
            });
            break;
          }

          approvalStatus = 'Approved';
          updateStatus(AGENT_STATUSES.RUNNING, {
            approvalStatus: 'Approved',
            pendingApproval: null,
            agentReasoning: `Operator approved ${stepDef.toolName}. Executing safely...`,
          });
        }

        // 2. Tool Execution with Bounded Retry on Recoverable Errors
        const stepStart = Date.now();
        let attempt = 0;
        let stepResult = null;
        let lastErr = null;

        while (attempt <= maxRetriesPerStep) {
          if (runtime.cancelled || abortController.signal.aborted) {
            throw new CancelledError();
          }
          let stepTimer;
          try {
            const toolFn = BROWSER_TOOLS[stepDef.toolName];
            if (!toolFn) {
              throw new ValidationError(`Tool "${stepDef.toolName}" is not registered.`);
            }

            stepResult = await Promise.race([
              toolFn(stepDef.args || {}, {
                taskId,
                session,
                browserManager: this.browserManager,
                settings,
                serverPort: options.serverPort || this.serverPort,
                onSecurityEvent: recordSecurityEvent,
              }),
              new Promise((_, reject) => {
                stepTimer = setTimeout(
                  () => reject(new StepTimeoutError(`Step ${stepCounter} (${stepDef.toolName}) timed out after ${stepTimeoutMs}ms.`)),
                  stepTimeoutMs
                );
                stepTimer.unref?.();
              }),
            ]);
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            const nonRetryable =
              err instanceof CancelledError ||
              err instanceof SecurityBlockedError ||
              err instanceof ValidationError;
            if (nonRetryable || attempt === maxRetriesPerStep) {
              break;
            }
            attempt += 1;
            this.db.updateTask(taskId, {
              agentReasoning: `Recoverable error on ${stepDef.toolName} (attempt ${attempt}/${maxRetriesPerStep}): ${err.message}. Retrying...`,
            });
            await new Promise((r) => setTimeout(r, 350));
          } finally {
            if (stepTimer) clearTimeout(stepTimer);
          }
        }

        const stepDuration = Date.now() - stepStart;

        if (lastErr) {
          this.db.addStep({
            taskId,
            stepNumber: stepCounter,
            action: stepDef.action,
            toolName: stepDef.toolName,
            toolArgs: stepDef.args,
            targetDomain,
            status: lastErr instanceof SecurityBlockedError ? 'Blocked' : 'Failed',
            riskLevel: perm.riskLevel,
            approvalStatus,
            errorMessage: lastErr.message,
            durationMs: stepDuration,
          });
          this.db.addAuditLog({
            taskId,
            action: stepDef.action,
            toolName: stepDef.toolName,
            targetDomain,
            riskLevel: perm.riskLevel,
            result: `ERROR: ${lastErr.message}`,
            durationMs: stepDuration,
            approvalStatus,
          });
          this.emitTaskEvent(taskId, 'step:failed', {
            stepNumber: stepCounter,
            toolName: stepDef.toolName,
            error: redactString(lastErr.message),
          });
          throw lastErr;
        }

        // 3. Record Observation & Update Active URL
        const activeUrlAfter = session.getActivePage()?.url() || stepResult?.finalUrl || stepResult?.currentUrl || currentUrl;
        if (activeUrlAfter && activeUrlAfter !== 'about:blank') {
          collected.sourceUrls.push(activeUrlAfter);
        }

        this.db.updateTask(taskId, { activeUrl: activeUrlAfter || null });

        this.db.addStep({
          taskId,
          stepNumber: stepCounter,
          action: stepDef.action,
          toolName: stepDef.toolName,
          toolArgs: stepDef.args,
          targetDomain: extractHostnameSafe(activeUrlAfter) || targetDomain,
          status: 'Completed',
          riskLevel: perm.riskLevel,
          approvalStatus,
          observation: stepResult,
          durationMs: stepDuration,
        });

        this.db.addAuditLog({
          taskId,
          action: stepDef.action,
          toolName: stepDef.toolName,
          targetDomain: extractHostnameSafe(activeUrlAfter) || targetDomain,
          riskLevel: perm.riskLevel,
          result: 'SUCCESS',
          durationMs: stepDuration,
          approvalStatus,
        });

        this.emitTaskEvent(taskId, 'step:completed', {
          stepNumber: stepCounter,
          toolName: stepDef.toolName,
          activeUrl: activeUrlAfter,
          durationMs: stepDuration,
          observationSummary: stepResult?.title || stepResult?.fileName || 'Completed',
        });

        // 4. Accumulate Observations & Dynamic Re-Planning
        if (stepDef.toolName === 'browser_extract_text') {
          collected.lastObservation = stepResult;
          if (Array.isArray(stepResult.headings)) {
            collected.headings.push(...stepResult.headings);
          }
          if (
            plan.workflowType === 'research_comparison' &&
            activeUrlAfter.includes('/laptops/')
          ) {
            collected.extractedProducts.push(parseLaptopProductFromObservation(stepResult, activeUrlAfter));
          }
        }

        if (stepDef.toolName === 'browser_extract_links' && Array.isArray(stepResult?.links)) {
          collected.links.push(...stepResult.links);
          if (
            plan.workflowType === 'research_comparison' &&
            !collected.dynamicProductPagesQueued
          ) {
            const productLinks = stepResult.links
              .filter((l) => /\/laptops\/[a-z0-9-]+/i.test(l.href))
              .slice(0, 4);
            if (productLinks.length > 0) {
              collected.dynamicProductPagesQueued = true;
              const budget = plan.parameters?.budget || 70000;
              const targetCount = plan.parameters?.targetCount || 3;
              // Inspect each product detail page cleanly
              let added = 0;
              for (const pl of productLinks) {
                if (added >= targetCount + 1) break;
                stepQueue.push(
                  {
                    stepNumber: stepCounter + stepQueue.length + 1,
                    action: `Open product detail page: ${pl.text || pl.href}`,
                    toolName: 'browser_open',
                    args: { url: pl.href },
                  },
                  {
                    stepNumber: stepCounter + stepQueue.length + 2,
                    action: `Extract verified specifications and price (budget <= ₹${budget.toLocaleString('en-IN')})`,
                    toolName: 'browser_extract_text',
                    args: {},
                  }
                );
                added += 1;
              }
            }
          }
        }

        if (
          stepDef.toolName === 'browser_inspect_dom' &&
          plan.workflowType === 'form_assistance' &&
          !collected.formInspected
        ) {
          collected.formInspected = true;
          const firstForm = stepResult?.forms?.[0];
          if (firstForm && Array.isArray(firstForm.fields)) {
            const userData = plan.parameters?.formData || {};
            const mappings = matchFormFieldsToData(firstForm.fields, userData);
            if (mappings.length > 0) {
              runtime.filledPreview = mappings;
              for (const m of mappings) {
                stepQueue.push({
                  stepNumber: stepCounter + stepQueue.length + 1,
                  action: `Fill field "${m.fieldLabel}"`,
                  toolName: 'browser_fill',
                  args: { selector: m.selector, value: m.value },
                });
              }
              stepQueue.push({
                stepNumber: stepCounter + stepQueue.length + 1,
                action: 'Capture filled form preview screenshot before requesting approval',
                toolName: 'browser_screenshot',
                args: { label: 'form_preview' },
              });
              stepQueue.push({
                stepNumber: stepCounter + stepQueue.length + 1,
                action: 'Submit form after explicit human approval',
                toolName: 'browser_submit_form',
                args: { selector: 'button[type="submit"], input[type="submit"]' },
              });
            }
          }
        }

        if (stepDef.toolName === 'browser_submit_form') {
          collected.formSubmissionResult = stepResult;
        }
      }

      // 5. Verification Phase
      updateStatus(AGENT_STATUSES.VERIFYING, {
        agentReasoning: 'Verifying extracted outputs, URLs, and completion criteria...',
      });

      const budget = plan.parameters?.budget;
      let filteredProducts = collected.extractedProducts;
      if (plan.workflowType === 'research_comparison' && budget) {
        filteredProducts = collected.extractedProducts
          .filter((p) => p.priceInr === null || p.priceInr <= budget)
          .slice(0, plan.parameters?.targetCount || 3);
      }

      const steps = this.db.getStepsForTask(taskId);
      const completedCount = steps.filter((s) => s.status === 'Completed').length;
      const verificationNotes = [];
      let verificationPassed = completedCount > 0;

      if (plan.workflowType === 'research_comparison') {
        verificationNotes.push(`Verified ${filteredProducts.length} laptop(s) matching budget criteria from source DOM.`);
        verificationPassed = filteredProducts.length > 0;
      } else if (plan.workflowType === 'form_assistance') {
        if (collected.formSubmissionResult) {
          verificationNotes.push(`Form submitted with human approval. Confirmation observed at ${collected.formSubmissionResult.currentUrl}.`);
        } else {
          verificationNotes.push('Form inspected/filled; submission awaited or declined by operator.');
        }
      } else {
        verificationNotes.push(`Verified ${collected.headings.length} heading(s) and ${collected.links.length} link(s) from ${collected.sourceUrls.length} source URL(s).`);
      }

      const durationMs = Date.now() - startTime;
      const currentTask = this.db.getTask(taskId);
      const securityEvents = this.db.getSecurityEvents({ taskId });

      const finalStatus = verificationPassed ? AGENT_STATUSES.COMPLETED : AGENT_STATUSES.FAILED;
      const report = buildExecutionReport({
        task: { ...currentTask, status: finalStatus, durationMs },
        steps,
        extractedItems: filteredProducts,
        sourceUrls: collected.sourceUrls,
        headings: collected.headings,
        links: collected.links,
        formSubmissionResult: collected.formSubmissionResult,
        securityEvents,
        verification: {
          passed: verificationPassed,
          status: verificationPassed ? 'VERIFIED' : 'FAILED_VERIFICATION',
          notes: verificationNotes,
        },
      });

      const finished = updateStatus(finalStatus, {
        browserStatus: 'Closed',
        completedAt: new Date().toISOString(),
        durationMs,
        report,
        errorMessage: verificationPassed ? null : 'Verification did not meet objective criteria.',
        agentReasoning: verificationPassed
          ? 'Objective verified and completed successfully.'
          : 'Task finished without meeting verification criteria.',
      });

      this.jsonLogger.writeTaskLog(taskId, {
        task: finished,
        steps,
        securityEvents,
        auditLogs: this.db.getAuditLogs({ taskId }),
        report,
      });

      this.emitTaskEvent(taskId, 'task:finished', { task: finished });
    } catch (err) {
      const durationMs = Date.now() - startTime;
      const isCancelled = err instanceof CancelledError || runtime.cancelled || abortController.signal.aborted;
      const terminalStatus = isCancelled ? AGENT_STATUSES.STOPPED : AGENT_STATUSES.FAILED;

      const steps = this.db.getStepsForTask(taskId);
      const securityEvents = this.db.getSecurityEvents({ taskId });
      const currentTask = this.db.getTask(taskId);

      const report = buildExecutionReport({
        task: {
          ...currentTask,
          status: terminalStatus,
          errorMessage: redactString(err.message),
          durationMs,
        },
        steps,
        extractedItems: collected.extractedProducts,
        sourceUrls: collected.sourceUrls,
        headings: collected.headings,
        links: collected.links,
        formSubmissionResult: collected.formSubmissionResult,
        securityEvents,
        verification: {
          passed: false,
          status: isCancelled ? 'STOPPED_BY_OPERATOR' : 'FAILED',
          notes: [redactString(err.message)],
        },
      });

      if (!isTerminalStatus(runtime.status)) {
        updateStatus(terminalStatus, {
          browserStatus: 'Closed',
          completedAt: new Date().toISOString(),
          durationMs,
          errorMessage: redactString(err.message),
          pendingApproval: null,
          approvalStatus: isCancelled ? 'Cancelled' : currentTask?.approvalStatus,
          report,
          agentReasoning: isCancelled
            ? 'Emergency kill switch activated. Session closed and logs preserved.'
            : `Execution halted: ${redactString(err.message)}`,
        });
      }

      const finalTask = this.db.getTask(taskId);
      this.jsonLogger.writeTaskLog(taskId, {
        task: finalTask,
        steps,
        securityEvents,
        auditLogs: this.db.getAuditLogs({ taskId }),
        report,
      });

      this.emitTaskEvent(taskId, 'task:finished', { task: finalTask });
    } finally {
      clearTimeout(timeoutTimer);
      await this.browserManager.closeSession(taskId).catch(() => {});
      this.runningContexts.delete(taskId);
    }
  }

  async stopTask(taskId) {
    const runtime = this.runningContexts.get(taskId);
    if (runtime) {
      runtime.cancelled = true;
      runtime.abortController.abort();
      if (runtime.approvalResolver) {
        runtime.approvalResolver('stopped');
      }
      await this.browserManager.closeSession(taskId).catch(() => {});
      this.db.addAuditLog({
        taskId,
        action: 'EMERGENCY_KILL_SWITCH',
        toolName: 'kill_switch',
        riskLevel: 'HIGH',
        result: 'STOPPED_BY_USER',
        approvalStatus: 'Operator Triggered',
      });
      return { stopped: true, taskId, immediate: true };
    }

    const existing = this.db.getTask(taskId);
    if (!existing) {
      throw new ValidationError(`Task "${taskId}" not found.`);
    }
    if (!isTerminalStatus(existing.status)) {
      const updated = this.db.updateTask(taskId, {
        status: AGENT_STATUSES.STOPPED,
        browserStatus: 'Closed',
        completedAt: new Date().toISOString(),
        errorMessage: 'Stopped by emergency kill switch.',
      });
      return { stopped: true, taskId, task: updated };
    }
    return { stopped: false, taskId, reason: `Task already in terminal state (${existing.status}).` };
  }

  async stopAllActiveTasks() {
    const activeIds = [...this.runningContexts.keys()];
    const results = await Promise.all(activeIds.map((id) => this.stopTask(id)));
    return { stoppedCount: results.filter((r) => r.stopped).length, results };
  }

  resolveApproval(taskId, approved) {
    const runtime = this.runningContexts.get(taskId);
    if (!runtime || !runtime.approvalResolver) {
      throw new ValidationError(`Task "${taskId}" is not currently waiting for approval.`);
    }
    runtime.approvalResolver(approved ? 'approved' : 'rejected');
    return { taskId, decision: approved ? 'approved' : 'rejected' };
  }
}

module.exports = {
  AgentOrchestrator,
  parseLaptopProductFromObservation,
  matchFormFieldsToData,
};
