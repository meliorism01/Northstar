FROM node:24-alpine
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node src ./src
COPY --chown=node:node profiles ./profiles

RUN mkdir -p /var/lib/northstar && chown -R node:node /var/lib/northstar
USER node

ENV NODE_ENV=production \
    VOICE_SERVICE_PORT=3104 \
    VOICE_SERVICE_HOST=0.0.0.0 \
    CALLING_DISPATCH_MODE=DRY_RUN \
    CALLING_TELEPHONY_ENABLED=false \
    CALLING_PSTN_PILOT_MODE=false \
    VOICE_PROVIDER_PROFILE=SARVAM_ONLY \
    VOICE_LEDGER_PATH=/var/lib/northstar/ledger.sqlite

EXPOSE 3104

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3104/ready || exit 1

STOPSIGNAL SIGTERM
CMD ["node", "src/server.js"]
