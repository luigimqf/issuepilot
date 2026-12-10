# Feature 008 — Saúde da configuração, `/issue-pilot:doc` e onboarding guiado

- **Requisitos do PRD:** RF-012, RF-013
- **Status:** implementada em 2026-12-08; roteiro manual com o Claude Code, o GitHub e a Claude API reais feito em 2026-12-09 (T38)
- **Aprovada por / em:** Luigi, 2026-12-08

## Objetivo

Um único serviço da API calcula as checagens de configuração (ok, aviso, faltando), com prioridade e próximo passo. O plugin as mostra no `/issue-pilot:doc` (somando checagens locais) e o console na tela Saúde da configuração. Itens bloqueantes impedem `spec` e `dev`. O `/issue-pilot:doc` oferece gerar um rascunho do `CLAUDE.md`. O console tem onboarding guiado no primeiro acesso.

## Escopo

**Inclui**
- Serviço `config-health` na API com as checagens do documento de visão:
  - **Autenticação e vínculo:** dev logado, tenant ativo, repositório vinculado a um projeto.
  - **Integrações:** issue tracker e Git conectados, tokens válidos, escopos necessários, mapeamento de status preenchido.
  - **`CLAUDE.md`:** existe, tem as seções mínimas, não conflita com regras do tenant.
  - **Perfil do projeto:** stack e comandos de teste/lint/build definidos; convenções de branch/commit/PR.
  - **Regras e conhecimento:** há regras ativas, documentos sem erro de ingestão, nenhuma regra em conflito com outra.
  - **Templates de tarefa:** template para cada tipo usado e DoR configurada.
  - **Ambiente do plugin:** versão compatível com a API, MCP server acessível.
- Checagens locais no plugin: comandos do perfil executáveis no repositório, `CLAUDE.md` local igual ao validado.
- Comando `plugin/commands/doc.md` e template `plugin/templates/CLAUDE.md.template`.
- Geração assistida do `CLAUDE.md`: a IA analisa o repositório e preenche o template; o arquivo é criado sem commit.
- Bloqueio: `GET /issues/{key}/context` responde 422 `CONFIG_INCOMPLETE` com pendências bloqueantes.
- Tela **Início / Saúde da configuração** com botão "Resolver" que leva à tela certa.
- **Onboarding guiado** em 5 etapas (dados da empresa → integrações → usuários → regras e documentos → primeiro projeto), retomável (`tenants.onboarding_step`).

**Não inclui**
- Correção automática de configurações.

## Comportamento esperado

```gherkin
Funcionalidade: Saúde da configuração

  Cenário: Tudo configurado
    Dado um projeto com integrações, mapeamento, perfil, regras, templates e CLAUDE.md válidos
    Quando rodo "/issue-pilot:doc"
    Então vejo todas as checagens como "ok"
    E a mensagem "Tudo pronto. Rode /issue-pilot:list para ver suas tarefas."

  Cenário: Ordem de prioridade
    Dado que faltam o CLAUDE.md (bloqueante) e um template de "spike" (aviso)
    Quando rodo "/issue-pilot:doc"
    Então o CLAUDE.md aparece antes do template, cada um com o próximo passo

  Cenário: Pendência bloqueante impede spec e dev
    Dado que o repositório não tem CLAUDE.md
    Quando rodo "/issue-pilot:spec --id PAG-42"
    Então vejo "Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver."

  Cenário: Gerar rascunho do CLAUDE.md
    Dado que o repositório não tem CLAUDE.md
    Quando rodo "/issue-pilot:doc" e aceito "Gerar rascunho do CLAUDE.md"
    Então o arquivo CLAUDE.md é criado com as seções obrigatórias do template, sem commit
    E vejo "Rascunho criado em CLAUDE.md. Peça ao Tech Lead para revisar e fazer o commit."

  Cenário: CLAUDE.md em conflito com regra
    Dado a regra blocker "Toda rota pública exige autenticação"
    E um CLAUDE.md que diz "rotas de /public não exigem autenticação"
    Quando a checagem roda
    Então o item "CLAUDE.md" aparece como "aviso" citando a regra e a versão (vindo de consistency_findings)

  Cenário: Comando do perfil não executável
    Dado o perfil com teste "pnpm test" num repositório sem pnpm
    Quando rodo "/issue-pilot:doc"
    Então o item "Perfil do projeto" aparece como "aviso": "O comando de teste não pôde ser executado: pnpm não encontrado."

  Cenário: Plugin incompatível
    Dado um plugin numa versão fora da faixa suportada pela API
    Quando rodo "/issue-pilot:doc"
    Então vejo "Atualize o plugin Issue-Pilot para a versão {mínima} ou superior." como bloqueante

  Cenário: Mesmas checagens no console
    Dado que sou Tech Lead
    Quando abro "Saúde da configuração"
    Então vejo as mesmas checagens do serviço, com o botão "Resolver" em cada item pendente

  Cenário: PO não vê a saúde
    Dado que sou PO
    Quando chamo GET /config-health
    Então recebo 403 com code "FORBIDDEN"

  Cenário: Onboarding no primeiro acesso
    Dado um tenant recém-criado
    Quando o Tenant Admin entra pela primeira vez
    Então vê o assistente na etapa "Dados da empresa"

  Cenário: Retomar onboarding
    Dado que concluí "Dados da empresa" e "Integrações"
    Quando volto ao console
    Então o assistente abre em "Usuários"
```

## Interface

- **Telas/mockups:** `design/telas/saude-da-configuracao.html`, `design/telas/onboarding.html` (aprovados por Luigi em 2026-12-08)
- **Endpoints (do contrato):** `GET /config-health`, `POST /repositories/{repositoryId}/claude-md-check`, `PATCH /tenant`
- **Entidades afetadas:** `Tenant` (`onboarding_step`), `Repository` (`claude_md_*`); leitura de todas as entidades de configuração

## Textos da interface

| Onde | Texto |
|---|---|
| Status | ok · aviso · faltando |
| Grupos | Autenticação e vínculo · Integrações · CLAUDE.md do projeto · Perfil do projeto · Regras e conhecimento · Templates de tarefa · Ambiente do plugin |
| Tudo ok (CLI) | Tudo pronto. Rode /issue-pilot:list para ver suas tarefas. |
| Bloqueio (CLI) | Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver. |
| Oferta de rascunho | Este repositório não tem CLAUDE.md. Quer que eu gere um rascunho a partir do código? |
| Rascunho criado | Rascunho criado em CLAUDE.md. Peça ao Tech Lead para revisar e fazer o commit. |
| Botão (console) | Resolver |
| Etapas do onboarding | Dados da empresa · Integrações · Usuários · Regras e documentos · Primeiro projeto |
| Onboarding concluído | Configuração inicial concluída. Acompanhe o que falta em Saúde da configuração. |

### Textos das checagens (aprovados por Luigi em 2026-12-08)

Cada item tem um título (mostrado também quando está ok), a mensagem quando está pendente e o próximo passo. `{…}` é preenchido pelo serviço. Itens "só no plugin" aparecem só no `/issue-pilot:doc`.

| Chave | Título | Mensagem (pendente) | Próximo passo |
|---|---|---|---|
| `auth.logged_in` (só no plugin) | Login | Você não está conectado. Rode /issue-pilot:login. | — |
| `auth.tenant_active` (só no plugin) | Empresa ativa | O acesso da empresa ao Issue-Pilot está suspenso. Fale com o administrador. | — |
| `auth.repository_linked` (só no plugin) | Repositório vinculado | Este repositório não está vinculado a nenhum projeto. | Peça a um Tech Lead ou Admin para vinculá-lo no console, em Projetos. |
| `plugin.version` | Versão do plugin | Atualize o plugin Issue-Pilot para a versão {mínima} ou superior. | Atualize o plugin no Claude Code e rode /issue-pilot:doc de novo. |
| `plugin.mcp_server` (só no plugin) | MCP server | — (sempre ok quando o comando responde) | — |
| `integrations.issue_tracker_connected` | Jira conectado | O Jira não está conectado. | Conecte o Jira em Integrações. |
| `integrations.git_connected` | GitHub conectado | O GitHub não está conectado. | Conecte o GitHub em Integrações. |
| `integrations.issue_tracker_credentials` | Acesso ao Jira | Não foi possível acessar o Jira com a conexão atual. | Reconecte o Jira em Integrações. |
| `integrations.git_credentials` | Acesso ao GitHub | Não foi possível acessar o GitHub com a conexão atual. | Reconecte o GitHub em Integrações. |
| `integrations.issue_tracker_scopes` | Permissões do Jira | A conexão com o Jira não tem todas as permissões necessárias: {escopos}. | Reconecte o Jira em Integrações e aceite todas as permissões. |
| `integrations.git_scopes` | Permissões do GitHub | A instalação do GitHub não tem todas as permissões necessárias: {permissões}. | Revise as permissões do app no GitHub e teste a conexão em Integrações. |
| `integrations.issue_tracker_webhook` (roteiro manual da 009; aprovado por Luigi em 2026-12-10) | Avisos do Jira | O Jira não está avisando sobre as mudanças nas tarefas. | Salve de novo a chave do Jira de um projeto em Projetos. Se o aviso continuar, reconecte o Jira em Integrações. |
| `integrations.status_mapping` | Mapeamento de status | O mapeamento de status não cobre todos os estados da pipeline: {estados}. | Complete o mapeamento em Mapeamento de status. |
| `integrations.status_sync` (feature 009, aprovado por Luigi em 2026-12-09) | Status do Jira em dia | Mapeamento de status desatualizado: o status "{status}" não existe mais no Jira. | Atualize o mapeamento em Mapeamento de status. |
| `claude_md.present` | CLAUDE.md presente | O repositório {repositório} não tem CLAUDE.md na raiz do branch padrão. | Crie o CLAUDE.md (o /issue-pilot:doc gera um rascunho), faça o commit e o push no branch padrão. |
| `claude_md.present` (ainda não verificado) | CLAUDE.md presente | O CLAUDE.md de {repositório} ainda não foi verificado. | Abra Projetos e use "Revalidar" no repositório. |
| `claude_md.sections` | Seções do CLAUDE.md | CLAUDE.md incompleto em {repositório}: faltam {seções}. | Acrescente as seções que faltam e faça o push no branch padrão. |
| `claude_md.rule_conflicts` | CLAUDE.md e regras | O CLAUDE.md de {repositório} conflita com a regra "{título}" (versão {n}): {explicação} | Ajuste o CLAUDE.md ou a regra, em Regras. |
| `claude_md.local_matches` (só no plugin) | CLAUDE.md local | O CLAUDE.md desta pasta é diferente do validado no branch padrão. | Faça o commit e o push do CLAUDE.md, ou descarte a mudança local. |
| `claude_md.local_matches` (arquivo grande demais; aprovado por Luigi em 2026-12-09) | CLAUDE.md local | O CLAUDE.md desta pasta tem mais de 200 mil caracteres e não pôde ser comparado com o validado. | Reduza o CLAUDE.md para menos de 200 mil caracteres. |
| `project_profile.test_command` | Comando de teste | O perfil de {repositório} não tem comando de teste. | Informe o comando de teste no perfil do projeto, em Projetos. |
| `project_profile.stack` | Stack | O perfil de {repositório} não descreve a stack. | Preencha a stack no perfil do projeto, em Projetos. |
| `project_profile.lint_command` | Comando de lint | O perfil de {repositório} não tem comando de lint. | Informe o comando de lint no perfil do projeto, em Projetos. |
| `project_profile.build_command` | Comando de build | O perfil de {repositório} não tem comando de build. | Informe o comando de build no perfil do projeto, em Projetos. |
| `project_profile.conventions` | Convenções de branch, commit e PR | O perfil do projeto não define: {convenções}. | Preencha as convenções no perfil do projeto, em Projetos. |
| `project_profile.commands_executable` (só no plugin) | Comandos do perfil | O comando de {teste, lint, typecheck ou build} não pôde ser executado: {executável} não encontrado. | Instale {executável} nesta máquina ou corrija o comando no perfil do projeto. |
| `rules.active` | Regras ativas | Nenhuma regra ativa vale para este escopo. | Cadastre as regras da empresa em Regras. |
| `rules.conflicts` | Regras sem conflito | Há regras em conflito: "{título A}" (versão {n}) e "{título B}" (versão {m}). | Revise as duas regras em Regras. |
| `knowledge.ingestion` | Documentos indexados | {n} documento(s) da base de conhecimento com falha na indexação. | Abra a Base de conhecimento, veja o motivo e envie uma nova versão. |
| `issue_templates.types` | Templates por tipo | Não há template de tarefa para: {tipos}. | Crie os templates que faltam em Templates de tarefa. |
| `issue_templates.definition_of_ready` | Definition of Ready | A Definition of Ready não está configurada. | Defina os critérios no Perfil da empresa ou marque campos obrigatórios nos templates. |

### Textos das telas (aprovados por Luigi em 2026-12-08, com os mockups)

| Onde | Texto |
|---|---|
| Saúde — título | Saúde da configuração |
| Saúde — apoio | O que falta para a pipeline rodar neste projeto. Resolva primeiro os itens bloqueantes. |
| Saúde — seletor | Projeto (opções: Só a empresa · nome de cada projeto) |
| Saúde — resumo com bloqueantes (projeto) | Há {n} pendência(s) bloqueante(s) e {m} aviso(s). Enquanto houver pendência bloqueante, a pipeline não roda neste projeto. |
| Saúde — resumo com bloqueantes (só a empresa) | Há {n} pendência(s) bloqueante(s) e {m} aviso(s). Escolha um projeto para ver também o CLAUDE.md e o perfil dos repositórios dele. |
| Saúde — resumo só com avisos | Nenhuma pendência bloqueante. Há {m} aviso(s) para revisar. |
| Saúde — resumo tudo ok (projeto) | Tudo certo com a configuração deste projeto. |
| Saúde — resumo tudo ok (só a empresa) | Tudo certo com a configuração da empresa. Escolha um projeto para ver também o CLAUDE.md e o perfil dos repositórios dele. |
| Saúde — selo do item bloqueante | Bloqueante |
| Saúde — projeto sem repositório | Este projeto ainda não tem repositório vinculado. Vincule um repositório em Projetos para ver o CLAUDE.md e o perfil dele aqui. |
| Saúde — erro ao carregar | Não foi possível carregar a saúde da configuração. Tente de novo. |
| Assistente — título | Configuração inicial |
| Assistente — apoio | Siga as etapas para deixar a empresa pronta para a pipeline. Você pode pular uma etapa e resolver depois. |
| Assistente — contagem | Etapa {n} de 5 |
| Assistente — etapa concluída (leitor de tela) | Concluída: |
| Assistente — Dados da empresa | Descreva a empresa, o glossário do negócio e a Definition of Ready. Isso entra em toda spec. · Abrir Perfil da empresa |
| Assistente — Integrações | Conecte o Jira e o GitHub para a pipeline ler as tarefas e abrir os PRs. · Abrir Integrações |
| Assistente — Usuários | Convide as pessoas da equipe e dê um papel a cada uma. · Abrir Usuários e papéis |
| Assistente — Regras e documentos | Cadastre as regras da empresa e envie os documentos que a pipeline deve consultar. · Abrir Regras · Abrir Base de conhecimento |
| Assistente — Primeiro projeto | Crie o primeiro projeto e vincule o repositório dele. · Abrir Projetos |
| Assistente — botões | Pular etapa · Continuar · Concluir (na última etapa) |
| Assistente — erro ao salvar | Não foi possível salvar a etapa. Tente de novo. |

Outros textos novos do CLI:

| Onde | Texto |
|---|---|
| Cabeçalho do relatório | Saúde da configuração — {projeto} ({repositório}) |
| Linha de item | [{status}] {título} — {mensagem} |
| Linha do próximo passo | Próximo passo: {texto} |
| Item bloqueante | (bloqueante) depois do status |
| Rascunho — arquivo já existe | Já existe um CLAUDE.md nesta pasta. Nada foi alterado. |
| Rascunho — seções faltando | O rascunho não tem todas as seções obrigatórias: faltam {seções}. Nada foi gravado. |
| Rascunho — fora de um repositório | Esta pasta não é um repositório Git. Nada foi gravado. |
| Linha do grupo (aprovada por Luigi em 2026-12-09) | {grupo}: {status}, antes dos itens do grupo; o status é o pior dos itens dele |
| Cabeçalho sem vínculo (aprovado por Luigi em 2026-12-09) | Saúde da configuração (repositório não vinculado: não há projeto nem repositório a citar) |
| Rascunho — seção sem informação (aprovado por Luigi em 2026-12-09) | A definir pelo Tech Lead. |

## Decisões registradas

- D11: template único de `CLAUDE.md` com as 6 seções obrigatórias da feature 003.
- Checagens bloqueantes: login, tenant ativo, repositório vinculado, Jira e GitHub conectados, `CLAUDE.md` presente com as 6 seções, comando de teste definido, plugin ≥ `PLUGIN_MIN_VERSION` (variável de ambiente da API). Todas as outras são avisos.
- Conflitos `CLAUDE.md` × regra e regra × regra vêm de `consistency_findings` (worker, ADR-0007) e são avisos.
- Deixado pronto pela 005 (2026-12-06): `consistency_findings` já tem as colunas dos dois tipos de achado (`rule_rule`, gravado pela 005, e o de `CLAUDE.md` × regra, que a 008 grava); `consistencyFindingsRepo.listOpenFindingsForRules` lê os achados abertos e a tela de Regras já os mostra. A checagem regra × regra roda no worker (`rules.consistency.check` e a varredura diária); nenhuma checagem de saúde foi implementada na 005.
- Deixado pronto pela 006 (2026-12-07): `GET /knowledge/documents?ingestionStatus=` lista os documentos pela situação da versão atual (`pending`, `processing`, `indexed`, `failed`), com `indexedVersion` e o motivo da falha em `versions[].ingestionError`. Nenhuma checagem de saúde sobre a base de conhecimento foi implementada na 006.
- Deixado pronto pela 007 (2026-12-08): login do CLI e verificação comum a toda ferramenta em `apps/mcp-server/src/session.ts` (logado, tenant ativo, `pipeline.execute` no projeto do repositório), com os textos da spec. O vínculo do repositório local vem de `GET /repositories/resolve` (404 = não vinculado) e a versão do plugin vai em `pluginVersion` no login (`cli_tokens.plugin_version`). Para as checagens "autenticação e vínculo" e "ambiente do plugin" do `/issue-pilot:doc`: a ferramenta nova é registrada em `apps/mcp-server/src/tools/` e o comando em `plugin/commands/`. `PLUGIN_MIN_VERSION` existe no `.env.example`, mas nada o lê ainda.
- Propostas aprovadas por Luigi em 2026-12-08, antes do plano:
  - P1: os mockups `saude-da-configuracao.html` e `onboarding.html` são a primeira tarefa do frontend, com parada para aprovação.
  - P2: `GET /config-health` com `repositoryId` aceita `config_health.read` ou `pipeline.execute` no projeto do repositório; sem `repositoryId`, exige `config_health.read`. O PO recebe 403 e a matriz de papéis não muda.
  - P3: a 008 entrega a verificação reutilizável no serviço `config-health` (422 `CONFIG_INCOMPLETE` com as pendências), testada na API. O cenário "Pendência bloqueante impede spec e dev" fica `@depende-011 @fixme`.
  - P4: a tela do console mostra as checagens do tenant e um seletor de projeto (`?projeto=<id>`); dentro do projeto, os itens de `CLAUDE.md` e de perfil aparecem por repositório. Tech Lead restrito a um projeto vê só os projetos dele.
  - P5: o modo `content` do `claude-md-check` não grava nada nem dispara IA; devolve as seções faltando do conteúdo enviado e `matchesValidated`, comparando com `repositories.claude_md_content_sha256` (coluna nova, gravada na validação pelo servidor).
  - P6: a migração marca os tenants existentes como `done`; só quem tem `users.manage` vê o assistente, só na tela Início, sem bloquear as outras telas; cada etapa é concluída ao continuar ou pular; o que falta de fato fica na Saúde.
  - P7: o índice único de `consistency_findings` passa a incluir o repositório.
- O que mudou na execução (2026-12-08):
  - `HealthCheck` ganhou `title` (os textos aprovados têm título por item), `repositoryId` e `repositoryFullName`; `GET /config-health` ganhou `projectId`.
  - O limite do corpo JSON da API subiu de 100 KB para 1 MB (`JSON_BODY_LIMIT`), para o modo `content` do `claude-md-check` aceitar os 200 mil caracteres do contrato.
  - A checagem `CLAUDE.md` × regra roda por evento, sem varredura agendada (ADR-0011): arquivo validado com conteúdo novo e regra criada ou alterada. "Revalidar" reenfileira a comparação enquanto o conteúdo validado ainda não foi comparado. Repositórios com o mesmo conteúdo são julgados uma vez por regra; o esforço e o teto de saída do modelo são os mesmos do juiz regra × regra.
  - Permissões que faltam no Jira e no GitHub usam as mesmas funções da tela Integrações (`missingScopes`, `requiredScopesFor`), não funções novas.
  - Tela Saúde: os grupos com pendência bloqueante vêm primeiro e os demais ficam na ordem do catálogo; itens ok mostram só o título.
  - Assistente: a etapa é guardada no navegador depois de gravada (sem recarregar a página), para a mensagem de conclusão aparecer quando ele some.
- Correções da revisão independente (2026-12-09, pedidas por Luigi):
  - `{estados}` em `integrations.status_mapping` e `{tipos}` em `issue_templates.types` usam os nomes pt-BR (os da tela Mapeamento de status e de Templates de tarefa), nunca a chave técnica: "Escalada", não `escalated`; "Spike", não `spike`.
  - O resumo da tela Saúde com pendência bloqueante segue o texto da spec à risca, também com zero avisos ("Há 1 pendência bloqueante e 0 avisos. …").
  - `CLAUDE.md` que some do branch padrão zera também `claude_md_consistency_sha256`: se o mesmo conteúdo voltar, ele é comparado de novo com as regras (antes, o achado resolvido no sumiço não voltava).
  - A linha do grupo e o cabeçalho sem vínculo do relatório e o texto das seções sem informação do rascunho entraram em "Outros textos novos do CLI".
- Ressalvas da revisão independente decididas por Luigi em 2026-12-09 (T42 a T49):
  - Subpasta (T42): o `/issue-pilot:doc` resolve a raiz do repositório (`git rev-parse --show-toplevel`). O `CLAUDE.md` lido, comparado e gravado é sempre o da raiz, mesmo com o Claude Code aberto numa subpasta; caminho relativo de comando do perfil também parte da raiz. "Esta pasta não é um repositório Git." só aparece fora de um repositório.
  - Cabeçalho do relatório (T43): a linha "Saúde da configuração — {projeto} ({repositório})" fica dentro do bloco de dados (nome de projeto e de repositório são dado do tenant); fora do bloco vai só "Saúde da configuração".
  - Regra que desiste do regra × regra (T44): quando a versão chega ao limite de falhas (`gave_up`), o worker encadeia mesmo assim a comparação da regra com o `CLAUDE.md`, uma vez, na desistência.
  - Mapeamento de status (T45): com projeto ou repositório no escopo, `integrations.status_mapping` usa o mapeamento efetivo do projeto (a sobreposição onde existir, o padrão do tenant no resto); sem projeto, o padrão do tenant.
  - Versão do plugin (T46): só o formato `x.y.z` é aceito. Qualquer outro (pré-lançamento como `1.0.0-beta`, texto livre) conta como incompatível e bloqueia, com o mesmo texto de `plugin.version`.
  - Oferta de rascunho (T48): só aparece quando o `CLAUDE.md` não existe no branch padrão nem na raiz local. Com o arquivo "ainda não verificado", não há oferta (o texto "Este repositório não tem CLAUDE.md" poderia ser falso).
  - `CLAUDE.md` local grande demais (T49): o item "CLAUDE.md local" aparece como aviso, com o texto novo da tabela de checagens; nada é enviado ao servidor.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma. As sete levantadas em 2026-12-08, antes do plano, foram respondidas no mesmo dia (P1 a P7 em "Decisões registradas").
