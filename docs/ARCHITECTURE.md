# BROWSERINTEL AI — System Architecture

> **See Beyond the Web. Act With Intelligence.**

## Architectural Overview

BROWSERINTEL AI is built on a modular, defense-in-depth architecture separating the presentation UI, REST/SSE API surface, autonomous planning & execution engine, Playwright browser automation sandbox, security enforcement layer, and SQLite/JSON persistence.

```mermaid
flowchart TD
    UI["Enterprise Dashboard (HTML5/CSS3/Vanilla JS)"] <-->|"REST + SSE Telemetry"| API["Express API + Helmet + Rate Limiter"]
    API --> ORCH["Autonomous Task Orchestrator"]
    ORCH <-->|"State Machine & Checkpoints"| DB["SQLite (tasks, steps, audit_logs, settings)"]
    ORCH -->|"Structured Logs"| JSONLOG["JSON Execution Logs"]
    ORCH <-->|"Structured Plans & Tool Selection"| AI["Gemini Client / Controlled Test Mode"]
    ORCH -->|"Risk & Approval Gate"| PERM["Permission System (LOW / MEDIUM / HIGH)"]
    ORCH -->|"URL + DNS + Redirect Checks"| URLVAL["URL & Domain Validator"]
    ORCH -->|"Untrusted Content Isolation"| PGUARD["Prompt Injection Guard"]
    ORCH <-->|"AbortController Kill Switch"| BROWSER["Playwright Browser Manager"]
    BROWSER --> TOOLS["Structured Browser Tools"]
    TOOLS <-->|"Sanitized DOM Observations"| WEB["Permitted External Websites & Controlled Test Lab"]
```

## Core Subsystems

1. **Autonomous Task Engine (`backend/agent/`)**
   - **`stateMachine.js`**: Enforces deterministic state transitions (`Idle` -> `Planning` -> `Running` <-> `Waiting for approval` -> `Verifying` -> `Completed` / `Failed` / `Stopped`).
   - **`planner.js`**: Parses natural-language instructions, extracts parameters (budgets, URLs, form fields), builds structured plans via Gemini or Controlled Test Mode, and validates every step before execution.
   - **`orchestrator.js`**: Executes the bounded observe-plan-act-verify loop with configurable step limits, per-step and per-task timeouts, bounded retries for recoverable errors, live SSE event broadcasting, and immediate Kill Switch cancellation.
   - **`reportGenerator.js`**: Synthesizes verified execution reports from actual DOM observations and exports Markdown, JSON, and CSV.

2. **Browser Automation Engine (`backend/browser/`)**
   - **`browserManager.js`**: Manages isolated Playwright Chromium contexts, navigation/redirect interception, tab lifecycle, screenshot storage, and forced teardown on cancellation.
   - **`tools.js`**: Exposes structured, schema-validated tools (`browser_open`, `browser_extract_text`, `browser_extract_links`, `browser_inspect_dom`, `browser_search`, `browser_click`, `browser_fill`, `browser_submit_form`, `browser_screenshot`, `browser_get_page_title`, `browser_get_current_url`, `browser_manage_tabs`, `browser_download`).

3. **Security Center (`backend/security/`)**
   - **`urlValidator.js`**: Enforces `http:`/`https:` schemes, blocks private/loopback/link-local/metadata IPs, enforces domain allowlisting, and resolves DNS ahead of navigation to mitigate DNS rebinding.
   - **`promptGuard.js`**: Separates untrusted webpage observations from trusted instructions using explicit data boundaries and inspects both visible text and hidden DOM nodes (`display:none`, `opacity:0`, `aria-hidden="true"`).
   - **`permissions.js`**: Classifies tools into `LOW`, `MEDIUM`, and `HIGH` risk tiers and pauses execution for explicit human approval on high-risk actions.
   - **`redactor.js`**: Scrubs API keys, bearer tokens, and secrets before persisting logs or returning HTTP responses.

4. **Persistence Layer (`backend/database/`)**
   - **`db.js`**: Node.js native `node:sqlite` (`DatabaseSync`) storing tasks, step traces, audit logs, security events, and runtime settings.
   - **`jsonLogger.js`**: Writes redacted per-task JSON execution logs with configurable retention pruning.
