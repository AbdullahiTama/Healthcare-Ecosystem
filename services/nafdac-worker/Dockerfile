# Built from the repository's root, because the worker uses packages/shared-pharmacovigilance:
#   docker build -f services/nafdac-worker/Dockerfile -t nafdac-worker .
# The tag must be the version of playwright in package.json: the image holds the browser of that version only.
FROM mcr.microsoft.com/playwright:v1.63.0-noble
ENV NODE_ENV=production PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /app
COPY packages/shared-pharmacovigilance/package.json packages/shared-pharmacovigilance/
COPY packages/shared-pharmacovigilance/src packages/shared-pharmacovigilance/src
COPY services/nafdac-worker/package.json services/nafdac-worker/package-lock.json services/nafdac-worker/
RUN cd services/nafdac-worker && npm ci --omit=dev
COPY services/nafdac-worker/src services/nafdac-worker/src
COPY services/nafdac-worker/scripts services/nafdac-worker/scripts
WORKDIR /app/services/nafdac-worker
USER pwuser
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=60s CMD node -e "fetch('http://127.0.0.1:'+(process.env.HEALTH_PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# node itself, not npm, so that a stop signal reaches the worker.
CMD ["node", "src/index.js"]
