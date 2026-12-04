#!/usr/bin/env bash
# Procura comandos destrutivos nas migrações que entram num deploy (constituição §7: migração
# destrutiva só com aprovação humana explícita). É uma heurística: a revisão do PR continua valendo.
#
# Uso: infra/scripts/check-destructive-migrations.sh <sha-implantado|""> <sha-novo>
#   sha-implantado vazio (primeiro deploy) ou fora do histórico: analisa todas as migrações.
# Saída: 0 = nada destrutivo; 3 = encontrou comando destrutivo; outro = erro.
set -euo pipefail

base="${1:-}"
head="${2:?sha novo}"

cd "$(dirname "$0")/../.."

migration_re='^packages/db/migrations/[^/]+\.sql$'

if [[ -n "$base" ]] && git cat-file -e "${base}^{commit}" 2>/dev/null; then
  files=$(git diff --name-only --diff-filter=AM "$base" "$head" -- packages/db/migrations | grep -E "$migration_re" || true)
else
  [[ -n "$base" ]] && echo "::warning::$base não está no histórico; analisando todas as migrações."
  files=$(git ls-tree -r --name-only "$head" -- packages/db/migrations | grep -E "$migration_re" || true)
fi

if [[ -z "$files" ]]; then
  echo "Nenhuma migração nova neste deploy."
  exit 0
fi

echo "Migrações neste deploy:"
echo "$files" | sed 's/^/  - /'

# Apagam ou reescrevem dados/estrutura. Ancorados no começo da instrução para não pegar
# REVOKE ... TRUNCATE nem gatilhos BEFORE TRUNCATE.
patterns=(
  '^[[:space:]]*DROP[[:space:]]+(TABLE|SCHEMA|DATABASE|VIEW|MATERIALIZED[[:space:]]+VIEW|TYPE|EXTENSION)\b'
  '\bDROP[[:space:]]+COLUMN\b'
  '^[[:space:]]*TRUNCATE\b'
  '^[[:space:]]*DELETE[[:space:]]+FROM\b'
  '^[[:space:]]*UPDATE[[:space:]]+[^[:space:]]+[[:space:]]+SET\b'
  '\bALTER[[:space:]]+COLUMN[[:space:]]+[^[:space:]]+[[:space:]]+(SET[[:space:]]+DATA[[:space:]]+)?TYPE\b'
  '\bRENAME[[:space:]]+(COLUMN|TO)\b'
)
regex=$(IFS='|'; echo "${patterns[*]}")

found=0
while IFS= read -r file; do
  if hits=$(git show "$head:$file" | grep -inE "$regex"); then
    found=1
    echo "::warning file=$file::Comando destrutivo:"
    echo "$hits" | sed 's/^/    /'
  fi
done <<<"$files"

if [[ $found -eq 1 ]]; then
  exit 3
fi
echo "Nenhum comando destrutivo encontrado."
