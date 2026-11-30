# Contributing to BROWSERINTEL AI

Thank you for contributing to **BROWSERINTEL AI**!

## Development Setup

1. Clone the repository and install dependencies:
   ```bash
   npm install
   npx playwright install chromium
   ```
2. Copy `.env.example` to `.env` and configure optional `GEMINI_API_KEY`:
   ```bash
   cp .env.example .env
   ```
   Never commit `.env` or API keys.
3. Start the server:
   ```bash
   npm start
   ```
4. Run the full automated test suite before opening a pull request:
   ```bash
   npm test
   ```

## Coding Standards

- Keep frontend, backend routes, agent orchestration, browser tools, and security modules strictly decoupled.
- Never execute arbitrary model-generated JavaScript (`eval`, `new Function`, or dynamic `page.evaluate(string)`).
- Any new browser tool must declare its schema in `backend/browser/tools.js` and its risk classification in `backend/security/permissions.js`.
- Pass all external strings through `redactString` / `redactObject` before logging and `escapeHtml` before rendering in the frontend.
