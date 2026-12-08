# plugin/

Plugin do Claude Code do issue-pilot: `commands/`, `agents/`, `skills/`, `templates/`, `hooks/`, o manifesto (`.claude-plugin/plugin.json`) e o `.mcp.json`.
Comandos na forma `/issue-pilot:<comando>` (ADR-0004), um arquivo por comando em `commands/`.

O plugin fala com o backend só pelo MCP server (`apps/mcp-server`), que é empacotado num arquivo único em `plugin/server/main.js` (ADR-0010). Essa pasta é gerada e fica fora do Git.

## Usar localmente

```bash
pnpm --filter @issue-pilot/mcp-server bundle   # gera plugin/server/main.js
claude --plugin-dir ./plugin                    # carrega o plugin sem marketplace
```

No Claude Code, rode `/issue-pilot:login`. Depois de mudar o plugin, `/reload-plugins`; para conferir o formato, `claude plugin validate ./plugin`.

O MCP server lê do ambiente:

| Variável | Para quê | Padrão |
|---|---|---|
| `MCP_API_URL` | Endereço da API. Fora da própria máquina, só HTTPS | `http://localhost:3000/api` (docker compose) |
| `ISSUE_PILOT_TOKEN_STORE` | `keychain` (cofre do sistema, com arquivo como alternativa) ou `file` | `keychain` |
| `ISSUE_PILOT_CONFIG_DIR` | Pasta do arquivo de credenciais | `~/.issue-pilot` |

O `.mcp.json` só repassa `MCP_API_URL`; as outras duas valem se estiverem no ambiente em que o Claude Code foi aberto.

## Onde o token fica

| Sistema | Cofre |
|---|---|
| macOS | Keychain (`security`) |
| Linux | Secret Service (`secret-tool`) |
| Windows | arquivo cifrado pelo DPAPI do usuário, em `ISSUE_PILOT_CONFIG_DIR` |

Sem cofre disponível, o token vai para `credentials.json` na mesma pasta, com permissão só para o dono. Para encerrar a sessão, revogue o dispositivo em "Meus dispositivos" no console.

## O que existe hoje (feature 007)

- `/issue-pilot:login`.
- Ferramentas MCP: `login_start`, `login_wait`, `search_knowledge` e `get_rules`. As outras oito do documento (`list_issues`, `get_issue_context`, `check_rule_conflict`, `save_spec`, `add_issue_comment`, `transition_issue`, `open_pull_request`, `record_gate_result`) estão registradas e passam pela verificação comum (login, tenant ativo, permissão), mas só são implementadas nas features 010 a 014.

A publicação num marketplace Git fica para o lançamento (ADR-0010).
