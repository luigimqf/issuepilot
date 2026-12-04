# syntax=docker/dockerfile:1
# Imagens do monorepo. Um target por uso (ADR-0006):
#   build    — monorepo inteiro compilado; usado pelo docker compose (api, worker, web e migrate)
#   migrate  — pnpm db:migrate / db:bootstrap no ECS (precisa do drizzle-kit e do tsx: imagem completa)
#   api, worker, web — imagens enxutas para o ECS (só dependências de produção, usuário sem root)
# O pipeline publica no ECR uma imagem por target com a tag do commit (infra/scripts/build-images.sh).
FROM node:22-alpine AS base
RUN npm install -g pnpm@9.15.0
WORKDIR /repo

FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
RUN pnpm build
ENV NODE_ENV=production

FROM build AS migrate
CMD ["pnpm", "db:migrate"]

# `pnpm deploy` copia cada app com as dependências de produção e os pacotes do workspace já
# compilados (campo "files": dist). O dist/.next dos apps é ignorado pelo git, por isso vai à parte.
FROM build AS prune
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm --filter @issue-pilot/api deploy --prod /out/api \
 && pnpm --filter @issue-pilot/worker deploy --prod /out/worker \
 && pnpm --filter @issue-pilot/web deploy --prod /out/web \
 && cp -r apps/api/dist /out/api/dist \
 && cp -r apps/worker/dist /out/worker/dist \
 && cp -r apps/web/.next /out/web/.next \
 && rm -rf /out/web/.next/cache

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
USER node

FROM runtime AS api
COPY --from=prune --chown=node:node /out/api ./
EXPOSE 3001
CMD ["node", "dist/main.js"]

FROM runtime AS worker
COPY --from=prune --chown=node:node /out/worker ./
CMD ["node", "dist/main.js"]

FROM runtime AS web
COPY --from=prune --chown=node:node /out/web ./
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "--port", "3000"]

# Sem --target, o build cai aqui: a imagem completa, como antes (docker compose).
FROM build
