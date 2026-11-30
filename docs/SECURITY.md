# Security Policy & Architecture (`SECURITY.md`)

BROWSERINTEL AI treats security as a primary architectural boundary rather than a post-processing layer.

## Threat Model & Defenses

### 1. Prompt Injection Defense
- **Trust Boundary Separation**: All webpage observations (`browser_extract_text`) are wrapped in `UNTRUSTED_DATA_ONLY` envelopes with explicit provenance metadata before ever reaching the AI reasoning layer.
- **Multi-Signal Detection (`backend/security/promptGuard.js`)**:
  - Scans both **visible text** and **visually hidden DOM elements** (`display:none`, `visibility:hidden`, `opacity:0`, `aria-hidden="true"`).
  - Detects instruction overrides, secret/API-key exfiltration attempts, arbitrary shell/command requests, system/assistant role spoofing, spoofed JSON tool-call payloads, and approval bypass directives.
  - Neutralizes detected directives inside sanitized observation text and logs `PROMPT_INJECTION_DETECTED` events.

### 2. Network, SSRF & DNS Rebinding Protection
- **Scheme Whitelist**: Only `http:` and `https:` are accepted (`file:`, `javascript:`, `data:` are blocked).
- **Private/Reserved IP Blocking**: Rejects IPv4 loopback (`127.0.0.0/8`), RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), cloud metadata (`169.254.169.254`), CGNAT, multicast, and IPv6 ULA/link-local/mapped addresses (`::1`, `fc00::/7`, `fe80::/10`).
- **DNS Rebinding Defense**: Resolves target hostnames via `dns.lookup(..., { all: true })` and verifies every returned address is public before Playwright navigates.
- **Redirect Interception**: Playwright's context-level route handler and post-navigation validator inspect every top-level navigation and HTTP 30x redirect against the domain allowlist and IP rules.
- **Controlled Test Lab Boundary**: Local access is restricted strictly to `/test-lab/*` on the configured server port when `allowControlledTestLab` is enabled.

### 3. Risk-Based Permission Gate
| Risk Tier | Tools | Enforcement |
|---|---|---|
| **LOW** | `browser_open`, `browser_extract_text`, `browser_extract_links`, `browser_inspect_dom`, `browser_screenshot`, `browser_get_page_title`, `browser_get_current_url`, `browser_manage_tabs`, `browser_search` | Auto-approved on allowlisted domains |
| **MEDIUM** | `browser_fill`, `browser_click` (non-submit), `browser_download` (when enabled) | Configurable approval; policy-checked |
| **HIGH** | `browser_submit_form`, submit-elevated `browser_click`, unregistered tools | Unknown tools blocked; form submission requires explicit human operator approval |

### 4. Secret Protection
- `GEMINI_API_KEY` is read strictly server-side from environment variables and never transmitted to frontend JavaScript, HTML, or browser pages.
- `backend/security/redactor.js` masks Google keys (`AIza...`), bearer tokens, generic `sk-` keys, and sensitive fields across SQLite records, JSON logs, SSE streams, and HTTP errors.

### 5. Emergency Kill Switch
- Clicking **STOP AGENT** (or calling `POST /api/tasks/stop-all` / `POST /api/tasks/:id/stop`) immediately triggers an `AbortController`, terminates pending approval waits, closes the Playwright browser context and process, marks the task `Stopped`, and preserves the audit log.
