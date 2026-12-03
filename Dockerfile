# Ink: Next.js standalone output on Node 22 (node:sqlite needs 22.5+), non-root, database on the /data volume.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Build-time values only: the real AUTH_SECRET and APP_URL come from the env file at run time.
ENV INK_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1 AUTH_SECRET=build-only-not-a-real-secret-0123456789 APP_URL=http://localhost:3000
RUN npm run build

# One-off jobs (npm run sync-aria / purge): full sources and dev dependencies, same non-root user. Not the default target.
FROM build AS tools
ENV INK_DB=/data/ink.db
RUN mkdir /data && chown node:node /data /app && ln -s /data/.google-token.json /app/.google-token.json
USER node
CMD ["npm", "run"]

FROM node:22-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 INK_DB=/data/ink.db
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
# Read from disk at run time (lib/claude.ts), so file tracing may not include it.
COPY --from=build --chown=node:node /app/lib/prompts ./lib/prompts
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.js"]
