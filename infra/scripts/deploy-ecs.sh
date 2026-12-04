#!/usr/bin/env bash
# Deploy de um ambiente no ECS, na ordem do infra/README.md (Pipeline):
#   1. confere a versão (SHA da main, imagens no ECR);
#   2. guarda de migração destrutiva (só segue com confirmação explícita);
#   3. pnpm db:bootstrap como task avulsa: no primeiro deploy do ambiente ou se pedido;
#   4. pnpm db:migrate como task avulsa (papel migrator);
#   5. troca a imagem de api, worker e web e espera estabilizar (o circuit breaker do ECS desfaz
#      um deploy que não sobe; aqui isso vira falha do job);
#   6. grava o SHA implantado em /issue-pilot/<ambiente>/deployed-revision.
#
# Uso: infra/scripts/deploy-ecs.sh <staging|production> [sha]
# Ambiente:
#   CONFIRM_DESTRUCTIVE=yes  aprova migração destrutiva neste deploy
#   RUN_DB_BOOTSTRAP=yes     roda pnpm db:bootstrap antes das migrações
#   PROMOTE_FROM=<ambiente>  sem sha: usa o SHA implantado nesse ambiente
#
# Logs das tasks avulsas não são copiados para o GitHub (erros de banco podem trazer parâmetros):
# o script aponta o log stream no CloudWatch.
set -euo pipefail

env_name="${1:?ambiente (staging|production)}"
tag="${2:-}"
confirm_destructive="${CONFIRM_DESTRUCTIVE:-no}"
run_bootstrap="${RUN_DB_BOOTSTRAP:-no}"

cd "$(dirname "$0")/../.."

param_prefix="/issue-pilot/$env_name"
work_dir=$(mktemp -d)
trap 'rm -rf "$work_dir"' EXIT

# Lê um parâmetro do SSM; devolve vazio se ele não existir (qualquer outro erro aborta).
ssm_get() {
  local out
  if out=$(aws ssm get-parameter --name "$1" --query Parameter.Value --output text 2>&1); then
    printf '%s' "$out"
  elif grep -q ParameterNotFound <<<"$out"; then
    printf ''
  else
    echo "$out" >&2
    return 1
  fi
}

# --- 1. Versão -----------------------------------------------------------------------------

if [[ -z "$tag" && -n "${PROMOTE_FROM:-}" ]]; then
  tag=$(ssm_get "/issue-pilot/$PROMOTE_FROM/deployed-revision")
  [[ -n "$tag" ]] || { echo "::error::$PROMOTE_FROM ainda não tem deploy para promover."; exit 1; }
  echo "Promovendo a versão implantada em $PROMOTE_FROM: $tag"
fi

if [[ ! "$tag" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Versão inválida: informe o SHA completo (40 caracteres) de um commit da main."
  exit 1
fi
if ! git merge-base --is-ancestor "$tag" HEAD; then
  echo "::error::$tag não é um commit da main."
  exit 1
fi

config=$(ssm_get "$param_prefix/deploy")
[[ -n "$config" ]] || { echo "::error::$param_prefix/deploy não existe: aplique o Terraform do ambiente."; exit 1; }
cfg() { jq -r "$1" <<<"$config"; }

cluster=$(cfg .cluster)
family_prefix=$(cfg .familyPrefix)
registry=$(cfg .ecrRegistry)
migrate_logs=$(cfg .migrateLogs)
mapfile -t services < <(cfg '.services[]')
network="awsvpcConfiguration={subnets=[$(cfg '.subnets | join(",")')],securityGroups=[$(cfg '.securityGroups | join(",")')],assignPublicIp=ENABLED}"

for app in migrate "${services[@]}"; do
  if ! aws ecr describe-images --repository-name "issue-pilot/$app" --image-ids "imageTag=$tag" >/dev/null; then
    echo "::error::Imagem issue-pilot/$app:$tag não está no ECR (o build roda no deploy de staging)."
    exit 1
  fi
done

previous=$(ssm_get "$param_prefix/deployed-revision")
echo "Ambiente: $env_name · implantado: ${previous:-nenhum} · novo: $tag"

# --- 2. Guarda de migração destrutiva ------------------------------------------------------

set +e
bash infra/scripts/check-destructive-migrations.sh "$previous" "$tag"
guard=$?
set -e
if [[ $guard -eq 3 ]]; then
  if [[ "$confirm_destructive" == "yes" ]]; then
    echo "::warning::Migração destrutiva aprovada explicitamente neste deploy."
  else
    echo "::error::Este deploy tem migração destrutiva. Revise e rode o workflow manualmente com 'confirmar_migracao_destrutiva'."
    exit 1
  fi
elif [[ $guard -ne 0 ]]; then
  exit "$guard"
fi

# --- Funções de ECS ------------------------------------------------------------------------

# Registra uma revisão nova da família, igual à última, trocando só a imagem. Imprime o ARN.
register_with_image() {
  local family="$1" image="$2" file="$work_dir/$1.json"
  aws ecs describe-task-definition --task-definition "$family" --query taskDefinition --output json \
    | jq --arg image "$image" '
        .containerDefinitions[0].image = $image
        | {family, taskRoleArn, executionRoleArn, networkMode, containerDefinitions, volumes,
           placementConstraints, requiresCompatibilities, cpu, memory, runtimePlatform, ephemeralStorage}
        | with_entries(select(.value != null))' >"$file"
  aws ecs register-task-definition --cli-input-json "file://$file" \
    --query taskDefinition.taskDefinitionArn --output text
}

# Roda uma task avulsa (migrate | db-bootstrap) com a imagem migrate e falha se ela não sair com 0.
run_one_off() {
  local name="$1" task_def task_arn task_id exit_code reason
  task_def=$(register_with_image "$family_prefix-$name" "$registry/issue-pilot/migrate:$tag")
  task_arn=$(aws ecs run-task \
    --cluster "$cluster" \
    --task-definition "$task_def" \
    --launch-type FARGATE \
    --network-configuration "$network" \
    --started-by "deploy-${GITHUB_RUN_ID:-manual}" \
    --query 'tasks[0].taskArn' --output text)
  if [[ -z "$task_arn" || "$task_arn" == "None" ]]; then
    echo "::error::Não foi possível iniciar a task $name."
    exit 1
  fi
  task_id="${task_arn##*/}"
  echo "$name: task $task_id iniciada; aguardando…"
  aws ecs wait tasks-stopped --cluster "$cluster" --tasks "$task_arn"

  exit_code=$(aws ecs describe-tasks --cluster "$cluster" --tasks "$task_arn" \
    --query 'tasks[0].containers[0].exitCode' --output text)
  echo "$name: logs em CloudWatch → $migrate_logs → $name/app/$task_id"
  if [[ "$exit_code" != "0" ]]; then
    reason=$(aws ecs describe-tasks --cluster "$cluster" --tasks "$task_arn" \
      --query 'tasks[0].stoppedReason' --output text)
    echo "::error::$name falhou (exit $exit_code; $reason). Nada foi implantado nos serviços."
    exit 1
  fi
  echo "$name: ok"
}

# --- 3 e 4. Banco ---------------------------------------------------------------------------

if [[ -z "$previous" || "$run_bootstrap" == "yes" ]]; then
  run_one_off db-bootstrap
fi
run_one_off migrate

# --- 5. Serviços ----------------------------------------------------------------------------

declare -A expected
for svc in "${services[@]}"; do
  expected[$svc]=$(register_with_image "$family_prefix-$svc" "$registry/issue-pilot/$svc:$tag")
  aws ecs update-service --cluster "$cluster" --service "$svc" \
    --task-definition "${expected[$svc]}" --query service.serviceName --output text >/dev/null
  echo "$svc: ${expected[$svc]##*/}"
done

echo "Aguardando os serviços estabilizarem…"
if ! aws ecs wait services-stable --cluster "$cluster" --services "${services[@]}"; then
  echo "::error::Os serviços não estabilizaram a tempo. Veja os eventos do serviço no console do ECS."
  exit 1
fi

# services-stable também fica verde depois de um rollback do circuit breaker: confere a revisão.
failed=0
for svc in "${services[@]}"; do
  read -r running rollout < <(aws ecs describe-services --cluster "$cluster" --services "$svc" \
    --query "services[0].deployments[?status=='PRIMARY'] | [0].[taskDefinition, rolloutState]" --output text)
  if [[ "$running" != "${expected[$svc]}" || "$rollout" != "COMPLETED" ]]; then
    echo "::error::$svc não ficou na revisão nova (rodando ${running##*/}, rollout $rollout): o ECS desfez o deploy."
    failed=1
  fi
done
[[ $failed -eq 0 ]] || exit 1

# --- 6. Registro ----------------------------------------------------------------------------

aws ssm put-parameter --name "$param_prefix/deployed-revision" --type String \
  --value "$tag" --overwrite >/dev/null
echo "Deploy de $tag em $env_name concluído: $(cfg .appUrl)"
