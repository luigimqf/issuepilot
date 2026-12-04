#!/usr/bin/env bash
# Constrói uma imagem por target do Dockerfile e publica no ECR com a tag do commit.
# As tags do ECR são imutáveis: imagem que já existe (re-execução do workflow) é pulada.
# Uso: infra/scripts/build-images.sh <registry> <sha>
set -euo pipefail

registry="${1:?registry do ECR}"
tag="${2:?sha do commit}"

cd "$(dirname "$0")/../.."

# migrate primeiro: é o estágio "build" completo, reaproveitado em cache pelos demais.
for app in migrate api worker web; do
  repo="issue-pilot/$app"
  if aws ecr describe-images --repository-name "$repo" --image-ids "imageTag=$tag" >/dev/null 2>&1; then
    echo "$repo:$tag já existe no ECR; pulando."
    continue
  fi
  docker build \
    --target "$app" \
    --label "org.opencontainers.image.revision=$tag" \
    --tag "$registry/$repo:$tag" \
    .
  docker push "$registry/$repo:$tag"
done
