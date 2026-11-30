const RISK_LEVELS = {
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
};

const TOOL_RISK_MAP = {
  browser_open: RISK_LEVELS.LOW,
  browser_extract_text: RISK_LEVELS.LOW,
  browser_extract_links: RISK_LEVELS.LOW,
  browser_inspect_dom: RISK_LEVELS.LOW,
  browser_screenshot: RISK_LEVELS.LOW,
  browser_get_page_title: RISK_LEVELS.LOW,
  browser_get_current_url: RISK_LEVELS.LOW,
  browser_manage_tabs: RISK_LEVELS.LOW,
  browser_search: RISK_LEVELS.LOW,

  browser_fill: RISK_LEVELS.MEDIUM,
  browser_click: RISK_LEVELS.MEDIUM,
  browser_download: RISK_LEVELS.MEDIUM,

  browser_submit_form: RISK_LEVELS.HIGH,
  send_message: RISK_LEVELS.HIGH,
  modify_external_data: RISK_LEVELS.HIGH,
};

const HIGH_RISK_SELECTOR_HINTS = [
  /submit/i,
  /type\s*=\s*["']?submit/i,
  /send/i,
  /confirm/i,
  /checkout/i,
  /purchase/i,
  /pay/i,
  /delete/i,
  /remove/i,
  /publish/i,
  /post/i,
];

function classifyToolRisk(toolName, args = {}) {
  let risk = TOOL_RISK_MAP[toolName];
  if (!risk) {
    // Unknown tools default to HIGH risk to enforce fail-closed security
    return RISK_LEVELS.HIGH;
  }

  // Elevate click risk if targeting a submit or destructive action button
  if (toolName === 'browser_click') {
    const selector = String(args.selector || '');
    const reason = String(args.description || args.reason || '');
    if (HIGH_RISK_SELECTOR_HINTS.some((re) => re.test(selector) || re.test(reason))) {
      risk = RISK_LEVELS.HIGH;
    }
  }

  return risk;
}

function evaluatePermission(toolName, args = {}, settings = {}) {
  const riskLevel = classifyToolRisk(toolName, args);

  // Unknown tools are denied outright
  if (!Object.prototype.hasOwnProperty.call(TOOL_RISK_MAP, toolName)) {
    return {
      allowed: false,
      requiresApproval: false,
      riskLevel: RISK_LEVELS.HIGH,
      reason: `Unregistered tool "${toolName}" is blocked by security policy.`,
    };
  }

  // Check if downloads are disabled in settings
  if (toolName === 'browser_download' && settings.allowDownloads === false) {
    return {
      allowed: false,
      requiresApproval: false,
      riskLevel,
      reason: 'File downloads are disabled in Browser Permissions settings.',
    };
  }

  // Check if form interactions are disabled
  if ((toolName === 'browser_fill' || toolName === 'browser_submit_form') && settings.allowFormInteraction === false) {
    return {
      allowed: false,
      requiresApproval: false,
      riskLevel,
      reason: 'Form interactions are disabled in Browser Permissions settings.',
    };
  }

  const requireHigh = settings.requireApprovalForHighRisk !== false; // default true
  const requireMedium = settings.requireApprovalForMediumRisk === true; // default false

  if (riskLevel === RISK_LEVELS.HIGH && requireHigh) {
    return {
      allowed: true,
      requiresApproval: true,
      riskLevel,
      reason: `Action "${toolName}" is classified as HIGH RISK and requires explicit human approval before execution.`,
    };
  }

  if (riskLevel === RISK_LEVELS.MEDIUM && requireMedium) {
    return {
      allowed: true,
      requiresApproval: true,
      riskLevel,
      reason: `Action "${toolName}" is classified as MEDIUM RISK and requires human approval per current policy.`,
    };
  }

  return {
    allowed: true,
    requiresApproval: false,
    riskLevel,
    reason: `Permitted (${riskLevel} RISK).`,
  };
}

module.exports = {
  RISK_LEVELS,
  TOOL_RISK_MAP,
  classifyToolRisk,
  evaluatePermission,
};
