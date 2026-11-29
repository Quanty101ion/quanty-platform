FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# Reproducible prod install from the lockfile; typescript/@types are devDependencies and are not installed.
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
ENV DATA_DIR=/data
EXPOSE 8080
# Node is PID 1 and handles SIGTERM itself (graceful drain in src/server.ts); no npm wrapper that would swallow it.
STOPSIGNAL SIGTERM
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
