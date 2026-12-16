FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
# python3 + Pillow run the art watermark script (assets/watermark/watermark.py) for the on-volume art archive.
# The last command fails the build if Pillow cannot be imported.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pil \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -c "import PIL; print('Pillow', PIL.__version__)"
COPY package.json package-lock.json ./
# Reproducible prod install from the lockfile; typescript/@types are devDependencies and are not installed.
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
ENV DATA_DIR=/data
EXPOSE 8080
# Node is PID 1 and handles SIGTERM itself (graceful drain in src/server.ts); no npm wrapper that would swallow it.
STOPSIGNAL SIGTERM
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
