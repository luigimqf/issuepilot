# syntax=docker/dockerfile:1
# Imagem única do monorepo para o ambiente local (docker compose): api, worker, web e
# migrações usam a mesma imagem com comandos diferentes. As imagens enxutas por app,
# para o ECR/ECS, entram junto com o pipeline de deploy (ADR-0006).
FROM node:22-alpine
RUN npm install -g pnpm@9.15.0
WORKDIR /repo

COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
RUN pnpm build

ENV NODE_ENV=production
