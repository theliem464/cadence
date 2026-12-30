# Build context = repository root
FROM node:22-bookworm-slim AS builder
ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@10.34.10 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
RUN pnpm install --frozen-lockfile
COPY packages/shared ./packages/shared
COPY apps/web ./apps/web
# API_INTERNAL_URL chỉ dùng lúc runtime (rewrites của Next đọc biến môi trường khi start)
ENV API_INTERNAL_URL=http://api:4000
RUN pnpm --filter @cadence/shared build && pnpm --filter @cadence/web build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV API_INTERNAL_URL=http://api:4000
COPY --from=builder /app ./
RUN chown -R node:node /app
USER node
EXPOSE 3000
CMD ["sh", "-c", "cd apps/web && node node_modules/next/dist/bin/next start -p 3000"]