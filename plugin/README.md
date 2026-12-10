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

## O que existe hoje (features 007 a 010)

- `/issue-pilot:login`.
- `/issue-pilot:doc`: mostra a saúde da configuração do repositório atual (o que está ok, o que falta e o próximo passo, em ordem de prioridade) e, se o repositório não tem `CLAUDE.md`, oferece gerar um rascunho a partir de `templates/CLAUDE.md.template`. O rascunho é gravado na raiz, sem commit, para o Tech Lead revisar.
- `/issue-pilot:list [--status <estados>] [--type <tipos>]`: as tarefas atribuídas a você nos projetos a que você tem acesso, com chave, título, tipo, prioridade e estado. Antes de listar, o servidor importa do Jira as suas tarefas com a label `issue-pilot` e revalida a Definition of Ready das que estão em `needs_info` ou `ready`.
- `/issue-pilot:show --id <chave>`: a tarefa, com o estado e o responsável. A spec atual, o histórico de feedback e o PR aparecem quando essas partes da pipeline existirem (features 011, 012 e 014).
- `/issue-pilot:status --id <chave>`: o estado, o checkpoint e o próximo passo sugerido.
- Ferramentas MCP: `login_start`, `login_wait`, `search_knowledge`, `get_rules`, `get_config_health`, `create_claude_md_draft`, `transition_issue` e `add_issue_comment` (as duas últimas desde a 0.3.0, feature 009: a transição é validada pela máquina de estados do servidor e o comentário é publicado no Jira pelo worker), e `list_issues`, `get_issue` e `get_issue_status` (desde a 0.4.0, feature 010: só leem; o conteúdo das tarefas sai num bloco marcado como dado). As outras cinco do documento (`get_issue_context`, `check_rule_conflict`, `save_spec`, `open_pull_request`, `record_gate_result`) estão registradas e passam pela verificação comum (login, tenant ativo, permissão), mas só são implementadas nas features 011 a 014.

## O que o `/issue-pilot:doc` faz na sua máquina

- Lê o `CLAUDE.md` da raiz do repositório e o envia ao Issue-Pilot só para comparar com o que foi validado no branch padrão. Nada é gravado no servidor (ADR-0011).
- Procura no `PATH` o executável de cada comando do perfil do projeto (teste, lint, typecheck, build). Nenhum comando é executado.
- Só grava um arquivo: o `CLAUDE.md` da raiz, quando você aceita o rascunho e o arquivo ainda não existe. Não roda `git`.

A publicação num marketplace Git fica para o lançamento (ADR-0010).
