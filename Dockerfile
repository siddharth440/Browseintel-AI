FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    HEADLESS_BROWSER=true \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

# Install dependencies first for layer caching
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Install Playwright Chromium and required system libraries
RUN npx playwright install --with-deps chromium && \
    rm -rf /var/lib/apt/lists/*

# Copy application source
COPY backend ./backend
COPY frontend ./frontend
COPY docs ./docs
COPY README.md LICENSE .env.example ./

# Create runtime data directory
RUN mkdir -p /app/data/logs /app/data/screenshots /app/data/downloads

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "backend/server.js"]
