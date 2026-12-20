# plugin/

Plugin do Claude Code do issue-pilot: `commands/`, `agents/`, `skills/`, `templates/`, `hooks/`, o manifesto (`.claude-plugin/plugin.json`) e o `.mcp.json`.
Comandos na forma `/issue-pilot:<comando>` (ADR-0004), um arquivo por comando em `commands/`.

O plugin fala com o backend só pelo MCP server (`apps/mcp-server`), que é empacotado num arquivo único em `plugin/server/main.js` (ADR-0010). O hook de `hooks/hooks.json` é outro arquivo do mesmo pacote (`plugin/server/hook.js`) e usa o mesmo cliente da API e o mesmo cofre. Essa pasta é gerada e fica fora do Git.

## Usar localmente

```bash
pnpm --filter @issue-pilot/mcp-server bundle   # gera plugin/server/main.js e hook.js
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

## O que existe hoje (features 007 a 014)

- `/issue-pilot:login`.
- `/issue-pilot:doc`: mostra a saúde da configuração do repositório atual (o que está ok, o que falta e o próximo passo, em ordem de prioridade) e, se o repositório não tem `CLAUDE.md`, oferece gerar um rascunho a partir de `templates/CLAUDE.md.template`. O rascunho é gravado na raiz, sem commit, para o Tech Lead revisar.
- `/issue-pilot:list [--status <estados>] [--type <tipos>]`: as tarefas atribuídas a você nos projetos a que você tem acesso, com chave, título, tipo, prioridade e estado. Antes de listar, o servidor importa do Jira as suas tarefas com a label `issue-pilot` e revalida a Definition of Ready das que estão em `needs_info` ou `ready`.
- `/issue-pilot:show --id <chave>`: a tarefa, com o estado, o responsável, a spec atual (versão, se foi aprovada, e as tarefas do plano) e o histórico de feedback. Com o PR aberto, mostra o endereço e o estado dele.
- `/issue-pilot:status --id <chave>`: o estado, o checkpoint e o próximo passo sugerido. Avisa quando a tarefa foi editada no Jira depois da spec.
- `/issue-pilot:spec --id <chave>`: gera a spec e o plano da tarefa (em `ready`, `spec_review` ou `escalated`). O servidor confere a configuração, o agente `spec-writer` lê o contexto, o `CLAUDE.md` e o repositório, escreve a spec, confere com as regras da empresa e salva a versão. A tarefa vai para `spec_review` e os arquivos ficam em `.issue-pilot/specs/<chave>/`.
- `/issue-pilot:feedback --id <chave> "<texto>" [--justify "<motivo>"]`: envia um feedback no checkpoint 1 ou 2. O servidor confere o texto contra as regras, a base de conhecimento e os critérios de aceite: aceito, a spec ganha uma versão só com o delta; recusado, a resposta cita a regra ou o documento; se muda o escopo, a tarefa volta ao PO. `--request-override "<justificativa>"` pede override da última recusa (um Tech Lead ou Admin decide no console), e `--apply` aplica o feedback depois de o override ser aprovado.
- `/issue-pilot:dev --id <chave>`: implementa o plano numa branch dedicada e roda os quality gates (em `spec_approved`, `implementing` ou `escalated`). O agente `implementer` executa só o que falta, com um commit por tarefa; depois rodam `test-runner`, `code-reviewer`, `security-auditor` e `acceptance-verifier`. Se algum falha, a correção é automática até o limite de iterações da empresa; estourado o limite, ou se um gate não pôde rodar, a tarefa fica `escalated`. Com todos aprovados, vai para `impl_review` (checkpoint 2). Rodado de novo depois de uma interrupção, retoma de onde parou.
- `/issue-pilot:approve --id <chave>`: aprova o checkpoint em que a tarefa está. No checkpoint 1, o plano: antes, compara os arquivos locais com a versão registrada; se forem diferentes, não aprova e oferece restaurar. No checkpoint 2, a implementação: o agente `pr-writer` escreve o título e o resumo, a branch é enviada ao GitHub e o PR é aberto como draft, com o checklist dos critérios de aceite, o resultado dos gates e o link da tarefa. No checkpoint 3, marca o PR como pronto para revisão.
- `/issue-pilot:pr --id <chave>`: abre o PR de uma tarefa já aprovada no checkpoint 2, quando a abertura falhou (GitHub fora do ar, branch recusada).
- Depois do checkpoint 3, quem move a tarefa é o GitHub: o merge a conclui, o PR fechado sem merge a deixa `escalated`, e uma revisão com mudanças pedidas vira um feedback do revisor, validado no servidor. Aceito, o próximo `/issue-pilot:dev` salva o delta na spec, implementa só o delta e passa de novo pelos gates e pelos checkpoints 2 e 3, reaproveitando o mesmo PR. Recusado (fere regra, contraria a base de conhecimento ou muda o escopo), o `/issue-pilot:status` diz por quê e o dev responde ao revisor no PR.
- Ferramentas MCP: `login_start`, `login_wait`, `search_knowledge`, `get_rules`, `get_config_health`, `create_claude_md_draft`, `transition_issue` e `add_issue_comment` (as duas últimas desde a 0.3.0, feature 009: a transição é validada pela máquina de estados do servidor e o comentário é publicado no Jira pelo worker), e `list_issues`, `get_issue` e `get_issue_status` (desde a 0.4.0, feature 010: só leem; o conteúdo das tarefas sai num bloco marcado como dado). Desde a 0.5.0 (feature 011): `get_issue_context`, `check_rule_conflict`, `save_spec`, `approve_checkpoint` e `restore_spec`, todas de pipeline (exigem `pipeline.execute` no projeto do repositório local). Desde a 0.6.0 (feature 012): `submit_feedback` e `request_override`, também de pipeline; o `save_spec` aceita o `feedbackId` do feedback que a versão aplica. Na 0.6.1 (feature 016), o aviso do `list_issues` sem conta do Jira vinculada aponta para a tela Minha conta do console. Desde a 0.7.0 (feature 013): `start_implementation`, `complete_plan_task`, `start_quality_gates`, `run_security_scan` e `record_gate_result`, todas de pipeline. Desde a 0.8.0 (feature 014): `get_pull_request_context` e `open_pull_request`, de pipeline, e o `approve_checkpoint` trata os três checkpoints.
- Agentes: `spec-writer` (escreve e salva a spec; só lê o repositório) e `rule-guardian` (confere um texto com as regras no servidor e explica o veredito). Da 013: `implementer`, `test-runner`, `code-reviewer`, `security-auditor` e `acceptance-verifier`. Da 014: `pr-writer` (escreve o título e o resumo do PR; o resto da descrição é montado pela ferramenta, no formato de `templates/pr.md.template`). Skills `escrever-spec`, `implementar` e `revisar`, e os modelos `templates/spec.md.template` e `templates/plan.json`.

## O que o GitHub App precisa para a revisão

O envio da branch usa o Git e a credencial do próprio dev (`git push origin <branch>`). O PR é aberto pelo GitHub App da empresa, que precisa da permissão de escrita em pull requests e de assinar dois eventos de webhook: "Pull request" e "Pull request review". Sem eles, o merge e a revisão não chegam ao Issue-Pilot e a tarefa fica parada em `in_code_review`.

## O que instalar para o `/issue-pilot:dev`

Nada é obrigatório. O plugin traz a própria verificação de segurança:

- **Segredos** nos commits da branch: chaves privadas, AWS, GitHub, GitLab, Slack, Google, Stripe, npm, Anthropic e OpenAI. Senhas e tokens sem formato próprio aparecem como "Possível segredo", e o `security-auditor` confere no código.
- **Vulnerabilidades** nas dependências que a branch mudou, lidas de `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `poetry.lock`, `uv.lock`, `requirements*.txt` com versões fixadas, `go.mod`, `Cargo.lock`, `Gemfile.lock`, `composer.lock` e `packages.lock.json`. Outro formato (Java, por exemplo) não reprova: o relatório diz "Dependências não verificadas".

Se estiverem no `PATH`, estas ferramentas são usadas, porque cobrem mais:

| Ferramenta | O que acrescenta |
|---|---|
| [gitleaks](https://github.com/gitleaks/gitleaks/releases) | mais formatos de segredo |
| [osv-scanner](https://google.github.io/osv-scanner/installation/) | mais linguagens, como Java |
| [Semgrep](https://semgrep.dev/docs/getting-started/) | apoio à análise estática |

## O que o `/issue-pilot:dev` faz na sua máquina

- Cria a branch da tarefa a partir do branch padrão como ele está na sua máquina (sem `git fetch`), escreve código e faz commits. Só começa se não houver mudança sem commit fora de `.issue-pilot/specs/<chave>/`.
- **Executa** os comandos de teste, lint, typecheck e build do perfil do projeto, cadastrados no console por um Tech Lead ou Admin. As permissões do Claude Code continuam valendo.
- Procura segredos no histórico da branch. Essa parte não sai da sua máquina.
- Se a branch mudou dependências, consulta o osv.dev, um serviço do Google, com os nomes e as versões dos pacotes, inclusive os de nome interno. Com o osv-scanner instalado, vão também hashes de arquivos. O código não é enviado. Sem acesso ao osv.dev, o gate termina em erro e a tarefa é escalada.
- Com o osv-scanner instalado, pode criar uma cópia temporária do repositório fora da sua pasta, para comparar com o branch padrão; ela é removida no fim.
- Envia ao Issue-Pilot o resultado de cada gate: resumo, achados com `arquivo:linha`, commit e nome da branch. Nunca trechos de código.
- Não faz `git push` nem abre PR: a branch só sobe na aprovação do checkpoint 2 (feature 014).

## O hook

Antes de cada comando de shell do Claude Code, o hook procura `git push` e abertura de PR; faz o mesmo com as ferramentas de um MCP server do GitHub que abrem PR ou gravam na branch. Se a branch é de uma tarefa do Issue-Pilot cujos quality gates ainda não passaram, o comando é barrado com o motivo. Subir só tags ou apagar uma branch do remoto não é barrado. Nos outros comandos e branches, ele sai sem consultar nada. Se o servidor não responder, o push da branch de uma tarefa também é barrado. Um `git push` seu, fora do Claude Code, não passa por ele.

## O que o `/issue-pilot:doc` faz na sua máquina

- Lê o `CLAUDE.md` da raiz do repositório e o envia ao Issue-Pilot só para comparar com o que foi validado no branch padrão. Nada é gravado no servidor (ADR-0011).
- Procura no `PATH` o executável de cada comando do perfil do projeto (teste, lint, typecheck, build). Nenhum comando é executado.
- Só grava um arquivo: o `CLAUDE.md` da raiz, quando você aceita o rascunho e o arquivo ainda não existe. Não roda `git`.

## O que o `/issue-pilot:spec` e o `/issue-pilot:approve` fazem na sua máquina

- O `spec-writer` lê o `CLAUDE.md` e os arquivos do repositório para escrever o design. O código não é enviado ao Issue-Pilot: só a spec que ele escreve.
- A ferramenta `save_spec` roda `git log -1 -- CLAUDE.md` para registrar o commit do arquivo usado, e grava dois arquivos na raiz do repositório, só depois de o servidor aceitar a versão: `.issue-pilot/specs/<chave>/spec.md` e `plan.json`. Eles entram no PR da tarefa; não os edite à mão.
- O `approve_checkpoint` relê esses dois arquivos e compara com a versão registrada (a quebra de linha do Windows e a formatação do JSON não contam como mudança). O `restore_spec` os regrava a partir do servidor, e só roda se você pedir.
- Nenhum dos dois faz commit nem push.

A publicação num marketplace Git fica para o lançamento (ADR-0010).
