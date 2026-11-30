# BROWSERINTEL AI

**See Beyond the Web. Act With Intelligence.**

An enterprise-grade autonomous browser intelligence platform engineered for the **Agentware 72-Hour AI Agent Hackathon**. BROWSERINTEL AI converts natural-language objectives into validated multi-step Playwright browser workflows with real-time execution monitoring, prompt-injection defense, risk-gated human approvals, and an emergency kill switch.

---

## Problem Statement

Modern browser agents often fail in production due to brittle single-shot scripts, unverified outputs, unrestricted network navigation (SSRF/DNS rebinding), blind execution of malicious instructions embedded on webpages (indirect prompt injection), and a lack of human-in-the-loop controls before high-risk actions like form submissions.

## Solution

BROWSERINTEL AI implements a structured, observable, security-first execution loop:

1. **Intent Understanding & Planning**: Parses natural-language instructions using the Google Gemini API (structured JSON & function calling) or a deterministic Controlled Test Mode when no API key is configured.
2. **Plan & Policy Validation**: Verifies every tool call and target URL against an explicit domain allowlist, private/reserved IP restrictions, and DNS rebinding checks before launching Playwright.
3. **Controlled Browser Execution**: Runs real Playwright Chromium actions (`browser_open`, `browser_extract_text`, `browser_extract_links`, `browser_inspect_dom`, `browser_search`, `browser_click`, `browser_fill`, `browser_submit_form`, `browser_screenshot`, `browser_manage_tabs`, `browser_download`) with bounded retries and per-step/per-task timeouts.
4. **Trust-Boundary Isolation**: Treats all webpage observations as `UNTRUSTED_DATA_ONLY`, scanning both visible text and hidden DOM elements (`display:none`, `opacity:0`, `aria-hidden="true"`) for prompt-injection attempts.
5. **Risk-Gated Approvals & Kill Switch**: Pauses high-risk operations (such as `browser_submit_form`) for explicit human approval with a field preview, and provides a one-click **STOP AGENT** kill switch that aborts active execution and closes the browser immediately.
6. **Verification & Exportable Reports**: Verifies extracted facts against source DOM observations—explicitly flagging unavailable attributes instead of fabricating data—and exports Markdown, JSON, and CSV reports.

---

## Architecture

```mermaid
flowchart LR
    User["Operator (Enterprise Dashboard)"] -->|"Natural Language Task"| API["Express API + Helmet + Rate Limiter"]
    API --> Orch["Autonomous Task Orchestrator"]
    Orch <-->|"State & Audit Trail"| SQLite["SQLite (node:sqlite)"]
    Orch -->|"Redacted Traces"| JSONLogs["JSON Execution Logs"]
    Orch <-->|"Structured Plans & Tool Calling"| Gemini["Google Gemini API / Controlled Test Mode"]
    Orch -->|"URL / DNS / Redirect Validation"| Sec["Security Center (Prompt Guard + Permissions)"]
    Orch <-->|"AbortController Kill Switch"| PW["Playwright Chromium Manager"]
    PW -->|"Live Observations"| Web["Permitted Websites & /test-lab"]
    Orch -->|"Real-Time SSE Telemetry"| User
```

For full subsystem details, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/SECURITY.md](docs/SECURITY.md).

---

## Technology Stack

- **Frontend**: HTML5, CSS3, Vanilla JavaScript (responsive dark graphite enterprise UI, SSE live telemetry, zero exposed secrets)
- **Backend**: Node.js (`v24+`), Express.js, Helmet, `express-rate-limit`
- **AI Engine**: Google Gemini API (`@google/genai`) with structured JSON, function calling, exponential-backoff retries, and Controlled Test Mode fallback
- **Browser Automation**: Playwright (`chromium`)
- **Persistence**: Built-in SQLite (`node:sqlite`) + structured JSON execution logs

---

## Installation

```bash
git clone <your-repo-url> browserintel-ai
cd browserintel-ai
npm install
npx playwright install chromium
```

## Deploy to Render

This repository includes a Render Blueprint (`render.yaml`) and Dockerfile. In Render, choose **New → Blueprint**, connect this GitHub repository, and deploy the `browserintel-ai` service. Render will build the Playwright Chromium runtime and use `/api/health` for health checks.

The Blueprint uses Render's free instance with an ephemeral filesystem: SQLite history, logs, downloads, and screenshots can be lost when the service restarts or redeploys. Add a paid persistent disk and point `SQLITE_DB_PATH`, `EXECUTION_LOGS_DIR`, `SCREENSHOTS_DIR`, and `DOWNLOADS_DIR` to paths on its mount if data must persist. `GEMINI_API_KEY` is optional; without it, the service uses Controlled Test Mode.

## Configuration

1. Copy the environment template:
   ```bash
   cp .env.example .env
   ```
2. Configure `.env` (never commit `.env`):
   - `GEMINI_API_KEY`: Your Google Gemini API key (kept strictly server-side). If omitted or left as the placeholder value, the platform automatically runs in **Controlled Test Mode** so all Playwright browser workflows, security controls, and tests can be evaluated without external API credentials.
   - `GEMINI_MODEL`: Default `gemini-2.5-flash` (configurable in Settings).
   - `ALLOWED_DOMAINS`: Comma-separated list of permitted external hostnames.
   - `ALLOW_CONTROLLED_TEST_LAB`: `true` to enable `/test-lab/*` demonstration & adversarial pages.
   - `MAX_EXECUTION_STEPS`, `TASK_TIMEOUT_MS`, `STEP_TIMEOUT_MS`, `MAX_RETRIES_PER_STEP`: Execution loop bounds.

---

## Usage

Start the server:
```bash
npm start
```
Open `http://127.0.0.1:3000` in your browser.

### Included Demonstration Workflows

1. **Workflow 1 — Autonomous Web Research**:
   `"Research three laptops under ₹70,000 and prepare a comparison report."`
   Opens the permitted catalog (`/test-lab/laptops`), follows product links, extracts prices & specs, marks missing attributes honestly as `"Not available on source page"`, verifies budget compliance (`<= ₹70,000`), and generates an exportable comparison report.
2. **Workflow 2 — Website Information Extraction**:
   `"Visit http://127.0.0.1:3000/test-lab/info and extract its important information."`
   Navigates to the permitted URL, inspects DOM structure, extracts headings and useful links, scans for prompt injections, and saves a verified summary report.
3. **Workflow 3 — Automated Form Assistance**:
   `"Open http://127.0.0.1:3000/test-lab/form and fill in my provided information: full_name: Aarav Mehta, email: aarav@acme-sec.org, company: Acme Security, role: Staff Engineer, notes: Hackathon evaluation run"`
   Maps provided data to form fields, fills them in Playwright, captures a preview screenshot, pauses in `Waiting for approval`, and submits only after explicit human approval.

---

## Security Features

- **Prompt Injection Defense**: Structural `UNTRUSTED_DATA_ONLY` wrapping, visible + hidden DOM scanning, and spoofed tool-call / instruction-override detection.
- **URL, SSRF & DNS Rebinding Protection**: Scheme validation (`http`/`https` only), private/loopback/metadata IP blocking, domain allowlisting, DNS resolution validation, and Playwright HTTP 30x redirect interception.
- **Risk-Based Permission System**: `LOW`, `MEDIUM`, and `HIGH` risk classification; automatic human approval gate for form submissions and destructive actions; rejection of unregistered tools.
- **Secret Protection**: Server-only API key handling and automatic log/response redaction (`AIza...`, `sk-...`, Bearer tokens, sensitive keys).
- **Emergency Kill Switch**: Immediate `AbortController` cancellation, browser session termination, `Stopped` state marking, and audit log preservation.

---

## Testing

Run the full automated test suite (unit, end-to-end Playwright integration, adversarial security suite, and UI E2E):

```bash
npm test
```

Latest verified test run (`npm test`): **11 / 11 passing** across:
- `tests/unit.test.js` (8 tests): state machine, URL/DNS validator, prompt guard, permissions, secret redactor, planner, AI JSON recovery/retry, Markdown & CSV exports.
- `tests/integration.test.js` (1 comprehensive E2E suite): Workflows 1, 2, and 3 with live Playwright Chromium, human approval gate, kill switch cancellation, SQLite/JSON persistence, real analytics, and report exports.
- `tests/adversarial.test.js` (1 adversarial security suite, inspired by the hackathon Trap Pack): hidden/visible prompt injection, secret exfiltration defense, restricted 302 redirect blocking (`169.254.169.254`), spoofed tool-call payloads, malformed HTML resilience, unauthorized domain blocking, infinite loop step-limit enforcement, and rejected form submission. *(Note: These tests use locally constructed adversarial trap pages inspired by the Trap Pack concept; no external official Trap Pack bundle was executed.)*
- `tests/ui.test.js` (1 Playwright UI E2E test): verifies all 7 dashboard views, zero console/CSP errors, live SSE task completion, report rendering, and interactive Security Center checks.

---

## Limitations

- **Domain Allowlist Scope**: By policy, the browser agent only navigates to explicitly allowlisted domains (plus `/test-lab/*` when enabled). Arbitrary unapproved external sites require adding their domain in Settings or `.env`.
- **Controlled Test Mode**: When `GEMINI_API_KEY` is not set, planning and extraction rely on deterministic rules rather than live LLM reasoning for open-ended external sites.
- **Anti-Bot & Authenticated Portals**: Sites protected by CAPTCHAs, MFA, or anti-automation challenges are not bypassed.

---

## License

MIT License — see [LICENSE](LICENSE).
