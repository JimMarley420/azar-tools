FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY v2/server.cjs v2/overlay.html v2/overlay.js ./v2/
COPY LICENSE.txt SOURCE-README.md Dockerfile .dockerignore ./
RUN tar -czf relay-source.tar.gz LICENSE.txt SOURCE-README.md Dockerfile .dockerignore package.json package-lock.json v2/server.cjs v2/overlay.html v2/overlay.js
ENV NODE_ENV=production V2_MODE=production V2_PORT=4051
USER node
EXPOSE 4051
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:4051/healthz',{signal:AbortSignal.timeout(3000)}).then(async r=>{if(!r.ok||await r.text()!=='ok')process.exitCode=1}).catch(()=>process.exitCode=1)"
CMD ["node", "v2/server.cjs"]
