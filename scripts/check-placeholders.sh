#!/usr/bin/env bash
# Lista os [[PREENCHER: ...]] que ainda faltam.
# Uso:
#   ./scripts/check-placeholders.sh                  # projeto inteiro
#   ./scripts/check-placeholders.sh specs/ contracts/
#   ./scripts/check-placeholders.sh --strict specs/  # sai com erro se houver pendências (para CI)
set -euo pipefail

cd "$(dirname "$0")/.."

strict=0
if [[ "${1:-}" == "--strict" ]]; then
  strict=1
  shift
fi

targets=("$@")
[[ ${#targets[@]} -eq 0 ]] && targets=(.)

pattern='\[\[PREENCHER'

matches=$(grep -rn --color=never \
  --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=_template \
  --exclude=check-placeholders.sh --exclude=COMECE-AQUI.md --exclude=PROMPTS.md \
  -E "$pattern" "${targets[@]}" 2>/dev/null || true)

if [[ -z "$matches" ]]; then
  echo "Nenhum placeholder pendente em: ${targets[*]}"
  exit 0
fi

echo "Placeholders pendentes por arquivo:"
echo "$matches" | cut -d: -f1 | sort | uniq -c | sort -rn | awk '{printf "  %4d  %s\n", $1, $2}'
total=$(echo "$matches" | wc -l | tr -d ' ')
echo
echo "Total: $total"
echo "Para ver as linhas: grep -rn '\[\[PREENCHER' ${targets[*]}"

[[ $strict -eq 1 ]] && exit 1
exit 0
