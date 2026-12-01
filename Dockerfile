FROM node:22-alpine

WORKDIR /app

COPY package.json standalone.js ./
COPY libs ./libs

USER node

ENV NODE_ENV=production \
    SYNC_HOST=0.0.0.0 \
    SYNC_PORT=8089

EXPOSE 8089

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.SYNC_PORT || 8089) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/standalone.js"]
