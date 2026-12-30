# Build context = repository root
# Ảnh gộp API (NestJS) + worker (BullMQ) cho Render Free Web Service (chạy chung 1 service, không cần background worker trả phí).
FROM node:22-bookworm-slim AS builder
ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@10.34.10 --activate
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
RUN pnpm install --frozen-lockfile
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
RUN pnpm --filter @cadence/shared build && pnpm --filter @cadence/db build && pnpm --filter @cadence/api build && pnpm --filter @cadence/worker build

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app ./
COPY scripts/start-api-worker.mjs ./scripts/start-api-worker.mjs
RUN mkdir -p /app/.data/storage && chown -R node:node /app/.data
EXPOSE 10000
USER node
# Không chạy migration tự động ở đây: schema đã được áp dụng lên Supabase (0001–0009) qua Supabase MCP.
CMD ["node", "scripts/start-api-worker.mjs"]
