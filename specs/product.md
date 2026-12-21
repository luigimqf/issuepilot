# Documento de Requisitos do Produto (PRD)

> Baseado em `specs/00-visao.md` e no documento "Issue-Pilot — Visão do Projeto" (2026-12-01).
> Cada requisito precisa de critérios de aceite testáveis.
> Termos em **negrito** devem existir em `specs/glossario.md`.

## 1. Personas

### P1 — Tenant Admin
- **Quem é:** Responsável pela conta da empresa no Issue-Pilot.
- **Objetivo:** Deixar o **Tenant** pronto para uso: integrações, usuários, papéis, templates, regras e base de conhecimento.
- **Frustrações hoje:** Configurar ferramentas de dev exige editar arquivos e usar terminal; não sabe o que falta configurar.
- **Nível técnico:** médio
- **Dispositivo principal:** desktop (console web)

### P2 — Tech Lead
- **Quem é:** Líder técnico da equipe.
- **Objetivo:** Garantir que toda entrega siga as **Regras** técnicas e o **Arquivo de referência do projeto** (`CLAUDE.md`); aprovar **Overrides**; revisar PRs.
- **Frustrações hoje:** IA gera código que fere padrões da empresa; não há registro de quem aprovou exceções.
- **Nível técnico:** alto
- **Dispositivo principal:** desktop (console web + plugin no Claude Code)

### P3 — PO / PM
- **Quem é:** Dono do produto.
- **Objetivo:** Criar **Tarefas** completas seguindo o **Template de tarefa**, com regras de negócio e **Critérios de aceite**, e ver o status real da entrega na ferramenta de tarefas.
- **Frustrações hoje:** Tarefas voltam com perguntas tarde demais; o status no Jira não reflete o andamento real.
- **Nível técnico:** baixo
- **Dispositivo principal:** desktop (Jira + console web)

### P4 — Developer
- **Quem é:** Dev da equipe.
- **Objetivo:** Entregar tarefas revisando plano, implementação e PR, sem digitar código ("zero code").
- **Frustrações hoje:** Gasta tempo descobrindo regras de negócio; correções na revisão obrigam a IA a refazer tudo.
- **Nível técnico:** alto
- **Dispositivo principal:** desktop (plugin no Claude Code)

### P5 — Auditor / Viewer
- **Quem é:** Pessoa de compliance.
- **Objetivo:** Ler o histórico e a trilha de auditoria de qualquer entrega, sem alterar nada.
- **Frustrações hoje:** Não há rastreabilidade entre pedido, plano, implementação e aprovação.
- **Nível técnico:** baixo
- **Dispositivo principal:** desktop (console web)

### P6 — Platform Admin
- **Quem é:** Operador do Issue-Pilot.
- **Objetivo:** Criar e gerenciar **Tenants**.
- **Frustrações hoje:** —
- **Nível técnico:** alto
- **Dispositivo principal:** desktop
- **Restrição:** não enxerga dados de negócio dos clientes por padrão.

> Fora do MVP: persona **Gestão / Diretoria** (dashboards e relatórios).

## 2. Perfis de acesso

Permissões base do MVP. Atribuições podem ser restritas por **Projeto**. Papéis customizados ficam para depois.

| Perfil | Pode | Não pode |
|---|---|---|
| Tenant Admin | Gerenciar usuários e papéis; configurar integrações e mapeamento de status; gerenciar regras e templates; enviar à base de conhecimento; criar projetos e vincular repositórios; aprovar override; ver auditoria; ver saúde da configuração | Gerar spec, implementar ou dar feedback |
| Tech Lead | Gerenciar regras e templates; aprovar regras sugeridas; enviar à base de conhecimento; criar projetos e vincular repositórios; gerar spec, implementar, dar feedback e aprovar checkpoints; aprovar override; decidir mudanças de escopo se o tenant permitir; ver auditoria; ver saúde da configuração | Gerenciar usuários e papéis; configurar integrações |
| PO / PM | Gerenciar templates de tarefa; editar perfil da empresa (DoR/DoD, glossário, padrão de PR); mapeamento de status; enviar à base de conhecimento; decidir mudanças de escopo | Gerenciar regras; gerar spec, implementar ou dar feedback; aprovar override; ver auditoria |
| Developer | Login no CLI; listar e ver tarefas atribuídas; gerar spec, implementar, dar feedback e aprovar checkpoints; pedir override | Qualquer configuração no console; aprovar override; ver auditoria |
| Auditor | Ver auditoria e histórico (somente leitura) | Alterar qualquer coisa |
| Platform Admin | Criar, suspender e excluir tenants | Ver dados de negócio dos tenants por padrão |

Matriz de permissões (código):

| Permissão (`Permission`) | tenant_admin | tech_lead | po | developer | auditor |
|---|---|---|---|---|---|
| `users.manage` | ✔ | | | | |
| `integrations.manage` | ✔ | | | | |
| `status_mappings.manage` | ✔ | | ✔ | | |
| `company_profile.manage` | ✔ | | ✔ | | |
| `projects.manage` | ✔ | ✔ | | | |
| `rules.manage` | ✔ | ✔ | | | |
| `issue_templates.manage` | ✔ | ✔ | ✔ | | |
| `knowledge.upload` | ✔ | ✔ | ✔ | | |
| `pipeline.execute` (spec, dev, feedback, approve, pr) | | ✔ | | ✔ | |
| `overrides.approve` | ✔ | ✔ | | | |
| `scope_changes.approve` | | ¹ | ✔ | | |
| `audit.read` | ✔ | ✔ | | | ✔ |
| `config_health.read` | ✔ | ✔ | | | |

¹ Só quando o tenant configura `scopeChangeApprover = po_or_tech_lead` (padrão: `po_only`).

## 3. Jornadas principais

### J1 — Onboarding do tenant até o primeiro projeto pronto
1. O Platform Admin cria o tenant e convida o Tenant Admin.
2. O Tenant Admin aceita o convite, entra no console e segue o **Onboarding guiado**: dados da empresa → integrações (Jira, GitHub) → usuários → regras e documentos → primeiro projeto.
3. O Tenant Admin configura o **Mapeamento de status**; o PO configura os **Templates de tarefa** e a **Definition of Ready**.
4. O Tech Lead vincula o repositório ao projeto e garante o `CLAUDE.md` (usando a geração assistida, se faltar).
5. A tela **Saúde da configuração** mostra todos os itens bloqueantes como ok.

### J2 — Da tarefa do PO ao PR mergeado (caminho feliz)
1. O PO cria a tarefa no Jira com a label `issue-pilot`, seguindo as seções do template do tipo na descrição.
2. O Issue-Pilot valida a **Definition of Ready**: a tarefa fica `ready`.
3. O dev roda `/issue-pilot:login` (uma vez) e `/issue-pilot:doc`; tudo ok.
4. O dev roda `/issue-pilot:list`, escolhe a tarefa e roda `/issue-pilot:spec --id <id>`.
5. O dev revisa a spec (CP1) e roda `/issue-pilot:approve --id <id>`.
6. O dev roda `/issue-pilot:dev --id <id>`; a IA implementa e os **Quality gates** passam.
7. O dev revisa a implementação (CP2) e aprova; a IA abre o PR draft.
8. O dev confere o PR (CP3) e aprova; o PR fica pronto para revisão de um terceiro.
9. O revisor aprova e faz o merge; a tarefa fica `done`.
10. Em cada passo o status no Jira é atualizado e um evento de auditoria é gravado.

### J3 — Tarefa incompleta volta ao PO
1. O PO cria uma tarefa com a label `issue-pilot`, mas sem critérios de aceite.
2. O Issue-Pilot marca a tarefa como `needs_info` e comenta no Jira o que falta.
3. O PO completa a tarefa; a validação passa e a tarefa fica `ready`.

### J4 — Feedback em conflito com regra e override
1. No CP1 o dev envia um feedback que fere uma regra `blocker`.
2. O feedback é recusado com explicação e citação da regra.
3. O dev pede override com `/issue-pilot:feedback --id <id> --request-override "<justificativa>"`; um Tech Lead aprova em "Aprovações pendentes" no console.
4. O override fica na auditoria e como comentário na tarefa; o dev aplica o feedback com `/issue-pilot:feedback --id <id> --apply` e a spec ganha nova versão.

### J5 — Quality gate falha até escalar
1. Após `/issue-pilot:dev`, o `test-runner` falha.
2. A IA corrige e roda de novo até o limite de iterações do tenant (padrão: 3).
3. Estourado o limite, a tarefa fica `escalated` com relatório do que falhou e por quê.
4. O dev ajusta e roda `/issue-pilot:dev` de novo.

### J6 — Auditoria de uma entrega
1. O Auditor abre a tela de Auditoria e filtra por tarefa.
2. Vê, em ordem, cada transição, versão de spec, feedback, gate, override e aprovação, com ator e data.

## 4. Requisitos funcionais

<!-- IDs nunca são reaproveitados. -->

### RF-001 — Isolamento multi-tenant

- **Prioridade:** MVP
- **Persona:** P1, P6
- **História:** Como Tenant Admin, quero que os dados da minha empresa fiquem isolados dos de outras empresas, para cumprir compliance e LGPD.

**Critérios de aceite**

```gherkin
Cenário: Usuário só vê dados do próprio tenant
  Dado os tenants "Acme" e "Globex", cada um com um projeto
  E que estou autenticado como usuário de "Acme"
  Quando listo os projetos
  Então vejo apenas o projeto de "Acme"

Cenário: Acesso direto a recurso de outro tenant
  Dado que estou autenticado como usuário de "Acme"
  Quando peço um projeto de "Globex" pelo id
  Então recebo 404 com código "NOT_FOUND"

Cenário: Consulta sem tenant definido no banco
  Dado uma conexão da aplicação sem "app.tenant_id" definido
  Quando ela consulta qualquer tabela de negócio
  Então nenhuma linha é retornada
```

**Regras de negócio**
- Toda tabela de negócio tem `tenant_id` e política de Row-Level Security.
- Busca vetorial sempre filtra por `tenant_id`.
- Segredos de integração são criptografados por tenant e nunca devolvidos em texto pela API.
- O Platform Admin não lê tabelas de negócio dos tenants.

**Fora de escopo deste requisito**
- Residência de dados por tenant.

---

### RF-002 — Autenticação no console

- **Prioridade:** MVP
- **Persona:** P1, P2, P3, P5
- **História:** Como usuário do console, quero entrar com minha conta corporativa para acessar o tenant da minha empresa.

**Critérios de aceite**

```gherkin
Cenário: Login com sucesso
  Dado que sou membro do tenant "Acme"
  Quando faço login no console
  Então vejo a tela inicial de "Acme" com o menu do meu papel

Cenário: Usuário sem vínculo com tenant
  Dado que me autentiquei no provedor mas não sou membro de nenhum tenant
  Quando acesso o console
  Então vejo a mensagem "Você ainda não foi convidado para nenhuma empresa."
```

**Regras de negócio**
- Autenticação via WorkOS AuthKit (ADR-0005). Organização do WorkOS ↔ tenant 1:1.

**Fora de escopo deste requisito**
- SSO/SAML e SCIM.

---

### RF-003 — Usuários, convites e papéis

- **Prioridade:** MVP
- **Persona:** P1
- **História:** Como Tenant Admin, quero convidar pessoas por e-mail e atribuir papéis, no tenant inteiro ou por projeto, para que cada um veja e faça só o que precisa.

**Critérios de aceite**

```gherkin
Cenário: Convidar usuário
  Dado que sou Tenant Admin
  Quando convido "ana@acme.com" com o papel Developer no projeto "Pagamentos"
  Então um convite é enviado por e-mail
  E, ao aceitar, Ana tem o papel Developer restrito a "Pagamentos"

Cenário: Papel sem permissão tenta gerenciar usuários
  Dado que sou Tech Lead
  Quando tento convidar um usuário
  Então recebo 403 com código "FORBIDDEN"

Cenário: Remover o último Tenant Admin
  Dado que sou o único Tenant Admin
  Quando tento remover meu papel de Tenant Admin
  Então vejo "O tenant precisa ter pelo menos um Tenant Admin."
```

**Regras de negócio**
- 5 papéis base no MVP: `tenant_admin`, `tech_lead`, `po`, `developer`, `auditor`.
- Atribuições com `project_id` valem só para aquele projeto.
- Toda mudança de papel gera evento de auditoria.
- Convites expiram em 7 dias. Desativar um usuário revoga seus tokens de CLI.
- Contas externas de um usuário (hoje, a do Jira) são vinculadas pelo próprio usuário em Minha conta (RF-029). O Tenant Admin não informa dado de conta de outro usuário. Quando o Jira expõe o e-mail, o sistema vincula sozinho.

**Fora de escopo deste requisito**
- Papéis customizados; papel Gestão.

---

### RF-004 — Projetos e repositórios

- **Prioridade:** MVP
- **Persona:** P1, P2
- **História:** Como Tech Lead, quero criar projetos e vincular repositórios do GitHub, para que o Issue-Pilot saiba onde cada tarefa é implementada.

**Critérios de aceite**

```gherkin
Cenário: Criar projeto e vincular repositório
  Dado que o GitHub está conectado
  Quando crio o projeto "Pagamentos" ligado ao projeto Jira "PAG" e vinculo "acme/payments"
  Então o projeto aparece na lista com o repositório e o status do CLAUDE.md

Cenário: Repositório sem CLAUDE.md
  Dado o repositório "acme/payments" sem CLAUDE.md na raiz
  Quando abro a tela de Projetos
  Então o repositório aparece com o aviso "CLAUDE.md ausente" como pendência bloqueante
```

**Regras de negócio**
- Hierarquia: Tenant → Projetos → Repositórios.
- Um repositório pertence a um único projeto.

---

### RF-005 — Integrações com Jira e GitHub

- **Prioridade:** MVP
- **Persona:** P1
- **História:** Como Tenant Admin, quero conectar Jira e GitHub com um clique, sem lidar com tokens, para que a pipeline leia tarefas e abra PRs.

**Critérios de aceite**

```gherkin
Cenário: Conectar Jira via OAuth
  Dado que sou Tenant Admin
  Quando clico em "Conectar Jira" e autorizo no Jira
  Então a integração aparece como "Conectada"
  E o token nunca é exibido na tela nem devolvido pela API

Cenário: Testar conexão com token expirado
  Dado uma integração com Jira cujo token foi revogado
  Quando clico em "Testar conexão"
  Então vejo "Não foi possível acessar o Jira. Reconecte a integração."
```

**Regras de negócio**
- Integrações sempre atrás de `IssueTrackerProvider`, `GitProvider` e `WebhookHandler`. Adicionar fornecedor novo não muda o workflow.
- Tokens com escopo mínimo, criptografados por tenant (AWS KMS).
- MVP: só Jira Cloud.

**Fora de escopo deste requisito**
- ClickUp, Linear, Azure Boards, GitHub Issues, GitLab, Bitbucket, Azure Repos.

---

### RF-006 — Mapeamento de status

- **Prioridade:** MVP
- **Persona:** P1, P3
- **História:** Como PO, quero ligar cada estado da pipeline a um status ou label do Jira, para que o quadro reflita o andamento real sem trabalho manual.

**Critérios de aceite**

```gherkin
Cenário: Mapear estado para status e label
  Dado que o Jira está conectado
  Quando ligo "spec_review" ao status "Em análise" com a label "ip:spec-review"
  Então a próxima transição para "spec_review" muda o status e aplica a label no Jira

Cenário: Estado sem status correspondente
  Dado que "quality_check" não tem status mapeado
  Quando uma tarefa entra em "quality_check"
  Então apenas a label configurada é aplicada no Jira
```

---

### RF-007 — Perfil da empresa e perfil do projeto

- **Prioridade:** MVP
- **Persona:** P1, P3, P2
- **História:** Como Tenant Admin, quero registrar dados da empresa, glossário, Definition of Ready e de Done, padrão de PR e o perfil técnico de cada projeto, para que isso entre em toda spec.

**Critérios de aceite**

```gherkin
Cenário: Salvar perfil do projeto
  Dado o projeto "Pagamentos"
  Quando defino stack, comandos de teste, lint, typecheck e build e convenções de branch, commit e PR
  Então o perfil é salvo e usado na próxima geração de spec

Cenário: Comando de teste ausente
  Dado o projeto "Pagamentos" sem comando de teste
  Quando a Saúde da configuração roda
  Então o item "Perfil do projeto" aparece como "faltando"
```

---

### RF-008 — Templates de tarefa

- **Prioridade:** MVP
- **Persona:** P3, P2
- **História:** Como PO, quero definir, por tipo de tarefa, quais campos são obrigatórios e com exemplos, para que as tarefas cheguem completas.

**Critérios de aceite**

```gherkin
Cenário: Criar template de bug
  Dado que sou PO
  Quando crio o template "bug" com os campos obrigatórios "Passos para reproduzir" e "Critérios de aceite"
  Então o template fica disponível e é usado na validação da Definition of Ready

Cenário: Tipo sem template
  Dado que não existe template para "spike"
  Quando a Saúde da configuração roda
  Então o item "Templates de tarefa" aparece como "aviso" citando "spike"

Cenário: Copiar modelo para o Jira
  Dado o template "bug"
  Quando o PO clica em "Copiar modelo"
  Então recebe o texto da descrição com uma seção "## <rótulo>" por campo, pronto para colar no Jira
```

**Regras de negócio**
- No MVP o template é seguido por seções na descrição da tarefa, com títulos iguais aos rótulos dos campos. Campos personalizados do Jira ficam para depois.
- Só 4 tipos de tarefa: `feature`, `bug`, `chore`, `spike`.

---

### RF-009 — Regras da empresa

- **Prioridade:** MVP
- **Persona:** P2, P1
- **História:** Como Tech Lead, quero cadastrar regras com escopo, categoria e severidade, e aprovar regras sugeridas pela IA, para que sejam aplicadas automaticamente em toda entrega.

**Critérios de aceite**

```gherkin
Cenário: Criar regra blocker
  Dado que sou Tech Lead
  Quando crio a regra "Nunca registrar dados pessoais em logs" com categoria "compliance" e severidade "blocker" no escopo do tenant
  Então a regra fica ativa na versão 1

Cenário: Editar regra gera nova versão
  Dado a regra ativa na versão 1
  Quando altero a descrição
  Então a regra passa para a versão 2 e a versão 1 continua consultável

Cenário: Regra sugerida pela IA
  Dado um documento enviado à base de conhecimento
  Quando a IA sugere uma regra a partir dele
  Então a regra fica "sugerida" e não vale até um Tech Lead ou Admin aprovar
```

**Regras de negócio**
- Severidades: `blocker`, `warning`, `info`. Categorias: `compliance`, `security`, `architecture`, `code`, `business`.
- Precedência: regra `blocker` do tenant > `CLAUDE.md` do projeto > base de conhecimento > preferência do dev no feedback.

---

### RF-010 — Base de conhecimento (RAG básico)

- **Prioridade:** MVP
- **Persona:** P1, P2, P3
- **História:** Como Tech Lead, quero enviar documentos da empresa (PDF e Markdown) para que a IA os use como contexto, sempre citando a fonte.

**Critérios de aceite**

```gherkin
Cenário: Upload e indexação
  Dado que sou PO
  Quando envio "politica-lgpd.pdf" no escopo do tenant
  Então vejo o status "Indexando" e depois "Indexado"
  E buscas por similaridade passam a retornar trechos com documento e versão

Cenário: Formato não suportado
  Quando envio "planilha.xlsx"
  Então vejo "Formato não suportado. Envie PDF ou Markdown."

Cenário: Falha de ingestão
  Dado um PDF sem texto extraível
  Quando a ingestão roda
  Então o documento fica "Falhou" com o motivo exibido
```

**Regras de negócio**
- Documentos versionados; a spec registra a versão usada.
- Busca sempre filtrada por tenant e pelo escopo (tenant/projeto/repositório).
- Embeddings Voyage AI `voyage-3.5` (1024 dimensões). Limite de 20 MB por arquivo; sem OCR.
- A IA no servidor (Claude API) pode sugerir regras a partir de documentos indexados (RF-009).

**Fora de escopo deste requisito**
- DOCX e TXT; Confluence, Notion e Google Drive.

---

### RF-011 — Login do CLI e vínculo do repositório

- **Prioridade:** MVP
- **Persona:** P4, P2
- **História:** Como dev, quero autenticar o plugin no meu tenant e vincular o repositório local a um projeto, para usar a pipeline pelo Claude Code.

**Critérios de aceite**

```gherkin
Cenário: Login por device flow
  Quando rodo "/issue-pilot:login"
  Então vejo um código e um link
  E, após confirmar no navegador, o plugin mostra "Conectado a Acme como ana@acme.com"

Cenário: Vincular repositório local
  Dado que estou logado e o repositório local tem remote "github.com/acme/payments"
  Quando o login termina
  Então o repositório local fica vinculado ao projeto "Pagamentos"

Cenário: Comando sem login
  Dado que não estou logado
  Quando rodo "/issue-pilot:list"
  Então vejo "Você não está conectado. Rode /issue-pilot:login."
```

**Regras de negócio**
- Todo comando checa autenticação, tenant e permissão antes de agir.
- O plugin fala com o backend só pelo MCP server.

---

### RF-012 — Saúde da configuração e geração assistida do CLAUDE.md

- **Prioridade:** MVP
- **Persona:** P4, P2, P1
- **História:** Como dev, quero rodar `/issue-pilot:doc` e saber o que falta e como resolver, em ordem de prioridade.

**Critérios de aceite**

```gherkin
Cenário: Tudo configurado
  Quando rodo "/issue-pilot:doc"
  Então vejo todas as checagens como "ok"

Cenário: Pendência bloqueante
  Dado que o repositório não tem CLAUDE.md
  Quando rodo "/issue-pilot:doc"
  Então o item "CLAUDE.md do projeto" aparece como "faltando" e bloqueante
  E "/issue-pilot:spec" e "/issue-pilot:dev" recusam rodar citando a pendência

Cenário: Gerar rascunho do CLAUDE.md
  Dado que o repositório não tem CLAUDE.md
  Quando aceito a oferta de gerar o rascunho
  Então um CLAUDE.md é criado a partir do template do plugin, sem commit, para o Tech Lead revisar

Cenário: Mesmas checagens no console
  Quando um Tech Lead abre a tela "Saúde da configuração"
  Então vê as mesmas checagens do "/issue-pilot:doc", com um botão para resolver cada item
```

**Regras de negócio**
- Checagens: autenticação e vínculo; integrações; `CLAUDE.md`; perfil do projeto; regras e conhecimento; templates de tarefa; ambiente do plugin.
- As checagens ficam num único serviço da API, usado pelo plugin e pelo console.
- Bloqueantes: login, tenant ativo, repositório vinculado, Jira e GitHub conectados, `CLAUDE.md` presente com as 6 seções obrigatórias, comando de teste definido, plugin na versão mínima suportada. Conflitos `CLAUDE.md` × regra e regra × regra são avisos.
- Template único de `CLAUDE.md` com 6 seções obrigatórias: Arquitetura e pastas; Padrões de código e nomenclatura; Bibliotecas aprovadas e proibidas; Como rodar testes, lint e build; Convenções de branch, commit e PR; Exemplos de referência.

---

### RF-013 — Onboarding guiado

- **Prioridade:** MVP
- **Persona:** P1
- **História:** Como Tenant Admin no primeiro acesso, quero um passo a passo para configurar a empresa sem precisar saber o que vem antes.

**Critérios de aceite**

```gherkin
Cenário: Primeiro acesso
  Dado um tenant recém-criado
  Quando o Tenant Admin entra no console pela primeira vez
  Então vê o assistente com as etapas: dados da empresa, integrações, usuários, regras e documentos, primeiro projeto

Cenário: Retomar onboarding
  Dado que concluí as duas primeiras etapas e saí
  Quando volto ao console
  Então o assistente continua na etapa "usuários"
```

---

### RF-014 — Máquina de estados e sincronização de status

- **Prioridade:** MVP
- **Persona:** P3, P4
- **História:** Como PO, quero que o status da tarefa no Jira reflita o estado real da pipeline, sem trabalho manual.

**Critérios de aceite**

```gherkin
Cenário: Transição válida
  Dado uma tarefa em "spec_review"
  Quando o dev aprova o checkpoint
  Então a tarefa vai para "spec_approved"
  E o status no Jira é atualizado conforme o mapeamento
  E um evento "issue.transitioned" é gravado

Cenário: Transição inválida
  Dado uma tarefa em "ready"
  Quando alguém tenta levá-la para "implementing"
  Então recebo 409 com código "INVALID_TRANSITION"

Cenário: Jira indisponível
  Dado que o Jira está fora do ar
  Quando uma transição acontece
  Então o estado interno muda, a sincronização fica pendente e é reprocessada depois
```

**Regras de negócio**
- 12 estados e transições definidos em `specs/glossario.md`.
- Mudança manual de status no Jira não altera o estado interno; o worker reaplica o status mapeado.
- Sincronização com retry: 8 tentativas, espera exponencial até 1 h.
- Toda transição e todo checkpoint geram `DomainEvent` com timestamp, tenant, projeto, ator e tarefa.

---

### RF-015 — Definition of Ready

- **Prioridade:** MVP
- **Persona:** P3
- **História:** Como PO, quero saber na hora o que falta na minha tarefa, para não descobrir isso quando o dev já começou.

**Critérios de aceite**

```gherkin
Cenário: Tarefa sem a label não entra
  Dado uma tarefa do projeto Jira "PAG" sem a label "issue-pilot"
  Quando ela é criada
  Então ela não entra na pipeline e nenhum comentário é feito

Cenário: Tarefa completa
  Dado uma tarefa "feature" com a label "issue-pilot" e todos os campos obrigatórios do template
  Quando a validação roda
  Então a tarefa fica "ready"

Cenário: Tarefa incompleta
  Dado uma tarefa "feature" sem "Critérios de aceite"
  Quando a validação roda
  Então a tarefa fica "needs_info"
  E um comentário no Jira diz "Faltam os campos: Critérios de aceite."
```

**Regras de negócio**
- Entram na pipeline só as tarefas de um projeto Jira mapeado que tenham a label `issue-pilot`.
- A DoR roda por webhook (criação e edição) e no `/issue-pilot:list`; checa só a presença das seções obrigatórias (sem IA).
- Tarefa editada no Jira em `needs_info`/`ready` é revalidada; depois disso o estado não muda e o `/issue-pilot:status` avisa que a tarefa mudou desde a versão da spec.

---

### RF-016 — Listar, ver e acompanhar tarefas no CLI

- **Prioridade:** MVP
- **Persona:** P4
- **História:** Como dev, quero ver as tarefas atribuídas a mim, com tipo, prioridade e estado, e o detalhe de cada uma.

**Critérios de aceite**

```gherkin
Cenário: Listar tarefas
  Quando rodo "/issue-pilot:list --status ready --type bug"
  Então vejo só os bugs "ready" atribuídos a mim nos projetos a que tenho acesso

Cenário: Ver tarefa
  Quando rodo "/issue-pilot:show --id PAG-42"
  Então vejo a tarefa, a spec atual, o histórico de feedback e o estado

Cenário: Status e próximo passo
  Quando rodo "/issue-pilot:status --id PAG-42"
  Então vejo o estado atual, os gates pendentes e o próximo passo sugerido

Cenário: Tarefa de projeto sem acesso
  Quando rodo "/issue-pilot:show --id FIN-7" de um projeto a que não tenho acesso
  Então vejo "Tarefa não encontrada."
```

---

### RF-017 — Geração da spec e checkpoint 1

- **Prioridade:** MVP
- **Persona:** P4
- **História:** Como dev, quero que a IA gere spec e plano a partir da tarefa, do contexto da empresa e do repositório, para eu só revisar.

**Critérios de aceite**

```gherkin
Cenário: Gerar spec
  Dado a tarefa "PAG-42" em "ready" e a configuração sem pendências bloqueantes
  Quando rodo "/issue-pilot:spec --id PAG-42"
  Então a spec v1 é gravada em ".issue-pilot/specs/PAG-42/spec.md" e "plan.json"
  E uma cópia é salva no backend
  E a tarefa vai para "spec_review"

Cenário: Spec cita as fontes
  Quando a spec é gerada
  Então a seção "Regras aplicáveis" cita cada regra e documento com a versão usada
  E registra o commit do CLAUDE.md usado

Cenário: Estado errado
  Dado a tarefa em "implementing"
  Quando rodo "/issue-pilot:spec --id PAG-42"
  Então vejo "A spec só pode ser gerada nos estados ready, spec_review ou escalated."

Cenário: Aprovar plano
  Dado a tarefa em "spec_review"
  Quando rodo "/issue-pilot:approve --id PAG-42"
  Então a tarefa vai para "spec_approved" e a aprovação é auditada com a versão da spec
```

**Regras de negócio**
- Conteúdo da spec: contexto (com `AC-n`), regras aplicáveis com citação, design técnico, plano (`T-n`), histórico.
- Toda nova versão de spec passa pela validação de conflito no servidor (Claude API) antes de ser salva.
- Os arquivos de `.issue-pilot/specs/` entram no PR da tarefa.
- `spec_generating` sem atividade por 2 h volta ao estado anterior.
- Conteúdo de tarefas, comentários e documentos é tratado como dado, nunca como instrução.

---

### RF-018 — Feedback com validação de conflito

- **Prioridade:** MVP
- **Persona:** P4
- **História:** Como dev, quero dar feedback nos checkpoints e ter a spec atualizada só com o delta, sem a IA refazer tudo.

**Critérios de aceite**

```gherkin
Cenário: Feedback aceito no CP1
  Dado a tarefa em "spec_review"
  Quando rodo "/issue-pilot:feedback --id PAG-42 \"usar fila em vez de cron\""
  Então o feedback vira comentário na tarefa com o meu nome no corpo (o comentário sai com a conta da integração)
  E a spec ganha a versão 2 com tarefas novas ou invalidadas

Cenário: Feedback em conflito com regra blocker
  Dado a regra blocker "Nunca registrar dados pessoais em logs"
  Quando envio o feedback "logar o CPF para depurar"
  Então o feedback é recusado com explicação e citação da regra e da versão
  E nenhuma versão nova de spec é criada

Cenário: Regra warning exige justificativa
  Dado a regra warning "Evitar dependências novas sem ADR"
  Quando envio um feedback que a fere sem "--justify"
  Então vejo "Este feedback conflita com uma regra de aviso. Reenvie com --justify \"<motivo>\"."

Cenário: Feedback fora de checkpoint
  Dado a tarefa em "implementing"
  Quando envio feedback
  Então vejo "Feedback só pode ser enviado nos estados spec_review ou impl_review."
```

**Regras de negócio**
- A validação de conflito roda no servidor (Claude API), compara o feedback com as regras efetivas, a base de conhecimento e os ACs, e é a única fonte de verdade do veredito.

---

### RF-019 — Override de regra

- **Prioridade:** MVP
- **Persona:** P4, P2
- **História:** Como Tech Lead, quero aprovar exceções a regras de forma explícita e auditada.

**Critérios de aceite**

```gherkin
Cenário: Pedir override
  Dado um feedback recusado por conflito com regra
  Quando rodo "/issue-pilot:feedback --id PAG-42 --request-override \"exigência contratual\""
  Então o pedido aparece em "Aprovações pendentes" no console e um comentário no Jira avisa os aprovadores

Cenário: Override aprovado
  Dado um feedback recusado por conflito com regra
  E um pedido de override do dev
  Quando um Tech Lead aprova o override
  Então o feedback fica liberado, o override fica na auditoria e vira comentário na tarefa
  E o dev aplica o feedback com "/issue-pilot:feedback --id PAG-42 --apply"

Cenário: Developer tenta aprovar override
  Quando um Developer tenta aprovar um override
  Então recebe 403 com código "FORBIDDEN"
```

---

### RF-020 — Feedback que muda escopo volta ao PO

- **Prioridade:** MVP
- **Persona:** P4, P3, P2
- **História:** Como PO, quero decidir mudanças de critério de aceite ou de regra de negócio, em vez de o dev decidir sozinho.

**Critérios de aceite**

```gherkin
Cenário: Feedback altera critério de aceite
  Dado a tarefa em "spec_review"
  Quando envio um feedback que remove o AC-2
  Então o feedback é marcado como mudança de escopo
  E a tarefa vai para "needs_info" com um comentário no Jira explicando a mudança proposta
  E a mudança aparece em "Aprovações pendentes" para quem pode decidi-la

Cenário: PO resolve editando a tarefa
  Dado uma mudança de escopo pendente
  Quando o PO ajusta os critérios no Jira
  Então a DoR passa, a tarefa volta a "ready" e o próximo "/issue-pilot:spec" gera uma nova versão sobre a spec existente

Cenário: Aprovar no console
  Dado uma mudança de escopo pendente
  Quando o PO a aprova em "Aprovações pendentes"
  Então a tarefa volta a "ready" com a decisão registrada, e o próximo "/issue-pilot:spec" a aplica

Cenário: Recusar no console
  Dado uma mudança de escopo pendente, vinda do checkpoint 1 ou do 2
  Quando o PO a recusa em "Aprovações pendentes"
  Então a tarefa volta ao checkpoint de onde veio ("spec_review" ou "impl_review") com a decisão registrada, e a spec e o código continuam como estavam

Cenário: Tech Lead decide quando o tenant permite
  Dado o tenant com "scopeChangeApprover = po_or_tech_lead"
  Quando um Tech Lead aprova uma mudança de escopo
  Então a decisão vale como a do PO

Cenário: Tech Lead sem permissão no padrão
  Dado o tenant com "scopeChangeApprover = po_only"
  Quando um Tech Lead tenta decidir uma mudança de escopo
  Então recebe 403 com código "FORBIDDEN"
```

**Regras de negócio**
- Configuração por tenant `scopeChangeApprover`: `po_only` (padrão) ou `po_or_tech_lead`.

---

### RF-021 — Implementação incremental

- **Prioridade:** MVP
- **Persona:** P4
- **História:** Como dev, quero que a IA implemente o plano tarefa por tarefa e, depois de feedback, só o delta.

**Critérios de aceite**

```gherkin
Cenário: Primeira implementação
  Dado a tarefa em "spec_approved"
  Quando rodo "/issue-pilot:dev --id PAG-42"
  Então a IA cria uma branch dedicada e implementa as tarefas "pending" em ordem
  E marca cada tarefa como "done"

Cenário: Implementar só o delta
  Dado a spec v3 com T-1 "done", T-2 concluída e depois "invalidated" pela v3 e T-4 "pending"
  Quando rodo "/issue-pilot:dev --id PAG-42"
  Então a IA reverte T-2, implementa T-4 e não toca em T-1
```

---

### RF-022 — Quality gates com correção automática e escalada

- **Prioridade:** MVP
- **Persona:** P4, P2
- **História:** Como Tech Lead, quero que nenhuma implementação chegue ao checkpoint 2 sem testes, revisão, segurança e critérios de aceite verificados.

**Critérios de aceite**

```gherkin
Cenário: Todos os gates passam
  Quando a implementação termina
  Então rodam test-runner, code-reviewer, security-auditor e acceptance-verifier
  E, todos passando, a tarefa vai para "impl_review" com o relatório dos gates

Cenário: Gate falha e é corrigido
  Dado que o test-runner falhou na iteração 1
  Quando a IA corrige
  Então os gates rodam de novo na iteração 2

Cenário: Limite estourado
  Dado o limite de 3 iterações
  Quando o test-runner falha na iteração 3
  Então a tarefa vai para "escalated" com o relatório do que falhou e por quê
```

**Regras de negócio**
- Gates bloqueantes no MVP: `test-runner`, `code-reviewer` (achados críticos), `security-auditor`, `acceptance-verifier`.
- O `acceptance-verifier` mapeia cada `AC-n` a uma evidência: o nome do teste ou a localização no código (`arquivo:linha`), nunca o trecho.
- Todo resultado de gate é gravado (`record_gate_result`) e vai para o relatório do CP2 e para a descrição do PR.
- Limite padrão de 3 iterações, configurável por tenant entre 1 e 10.
- `security-auditor`: segredos nos commits da branch, vulnerabilidades nas dependências que ela muda (base pública do osv.dev) e revisão SAST pelo agente. O dev não precisa instalar nada: gitleaks, osv-scanner e Semgrep são usados se existirem. Arquivo de dependências que o plugin não sabe ler não reprova e aparece no relatório como não verificado. Reprova com segredo nos commits da branch, vulnerabilidade alta ou crítica que a branch introduziu ou achado SAST crítico; o que já existia no branch padrão vai só para o relatório.
- Gate que não pôde rodar (`error`) leva a tarefa direto a `escalated`.
- Hook do plugin bloqueia `git push` da branch da tarefa e a abertura de PR enquanto os gates bloqueantes da iteração atual não passaram; commits locais são livres.
- O backend confia nos resultados enviados pelo plugin (ADR-0002), mas só abre o PR se o head da branch for o commit avaliado pelos gates.

---

### RF-023 — Checkpoint 2 e abertura do PR draft

- **Prioridade:** MVP
- **Persona:** P4
- **História:** Como dev, quero aprovar a implementação e ter o PR aberto como draft, com descrição gerada da spec e link para a tarefa.

**Critérios de aceite**

```gherkin
Cenário: Aprovar implementação
  Dado a tarefa em "impl_review"
  Quando rodo "/issue-pilot:approve --id PAG-42"
  Então um PR draft é aberto no GitHub com título, descrição, checklist dos ACs, resultado dos gates e link para a tarefa
  E a tarefa vai para "pr_draft"

Cenário: Falha ao abrir o PR
  Dado que o GitHub recusou a abertura do PR
  Quando aprovo o CP2
  Então a tarefa continua em "impl_review" com a mensagem do erro
  E posso tentar de novo com "/issue-pilot:pr --id PAG-42"
```

**Regras de negócio**
- O PR é sempre aberto como draft no MVP. Título, descrição e checklist são gerados pelo agente `pr-writer`.
- O push da branch acontece só na abertura do PR.

---

### RF-024 — Checkpoint 3, revisão de terceiro e merge

- **Prioridade:** MVP
- **Persona:** P4, P2
- **História:** Como dev, quero marcar o PR como pronto para revisão e ver a tarefa concluída quando for mergeada.

**Critérios de aceite**

```gherkin
Cenário: Pronto para revisão
  Dado a tarefa em "pr_draft"
  Quando rodo "/issue-pilot:approve --id PAG-42"
  Então o PR sai de draft e a tarefa vai para "in_code_review"

Cenário: Merge
  Dado a tarefa em "in_code_review"
  Quando o PR é mergeado no GitHub
  Então a tarefa vai para "done"

Cenário: Revisor pede mudanças
  Dado a tarefa em "in_code_review"
  Quando o revisor pede mudanças no GitHub
  Então os comentários da revisão viram um feedback de origem "revisor", validado no servidor
  E, aceito, o feedback fica pendente de aplicação e a tarefa continua em "in_code_review"
  E o próximo "/issue-pilot:dev" leva a tarefa a "implementing", salva o delta na spec, implementa só o delta, roda os gates e passa de novo pelo CP2 e pelo CP3, reaproveitando o mesmo PR

Cenário: PR fechado sem merge
  Dado a tarefa em "in_code_review"
  Quando o PR é fechado sem merge
  Então a tarefa vai para "escalated" com o motivo "PR fechado sem merge"
```

**Regras de negócio**
- O revisor terceiro não precisa ser usuário do Issue-Pilot.

---

### RF-025 — Trilha de auditoria

- **Prioridade:** MVP
- **Persona:** P5, P1, P2
- **História:** Como Auditor, quero ver quem fez o quê, quando, em qual versão da spec e com qual regra citada.

**Critérios de aceite**

```gherkin
Cenário: Filtrar eventos por tarefa
  Dado que sou Auditor
  Quando filtro a auditoria pela tarefa "PAG-42"
  Então vejo os eventos em ordem cronológica com ator, tipo, versão da spec e regra citada

Cenário: Evento é imutável
  Quando qualquer usuário ou serviço tenta alterar ou apagar um evento
  Então a operação é recusada pelo banco

Cenário: Developer sem acesso à auditoria
  Quando um Developer chama GET /audit-events
  Então recebe 403 com código "FORBIDDEN"
  E o menu "Auditoria" não aparece para ele
```

**Regras de negócio**
- Log append-only modelado para agregação futura (analytics).
- Quem tem `audit.read` só em projetos vê os eventos desses projetos (menos os de papel atribuído ou removido) e os eventos de regras do tenant; o detalhe de um evento mostra o texto do feedback, a regra com versão e a explicação do conflito (feature 015, ADR-0019).

---

### RF-026 — Gestão de tenants pelo Platform Admin

- **Prioridade:** MVP
- **Persona:** P6
- **História:** Como Platform Admin, quero criar um tenant e convidar seu primeiro Tenant Admin.

**Critérios de aceite**

```gherkin
Cenário: Criar tenant
  Quando rodo "pnpm platform:create-tenant --name Acme --slug acme --admin admin@acme.com"
  Então a organização é criada no WorkOS, os 5 papéis base são criados e o convite é enviado

Cenário: Platform Admin não vê dados de negócio
  Quando o Platform Admin tenta listar projetos de "Acme"
  Então recebe 403 com código "FORBIDDEN"
```

**Regras de negócio**
- No MVP não há console de plataforma: o Platform Admin usa um script de operação que chama `POST /platform/tenants`.

---

### RF-029 — Vincular as próprias contas externas

- **Prioridade:** MVP
- **Persona:** P1, P2, P3, P4, P5
- **História:** Como usuário, quero vincular eu mesmo a minha conta do Jira, para minhas tarefas aparecerem sem depender de um Admin.

**Critérios de aceite**

```gherkin
Cenário: Vincular a conta do Jira
  Dado que não tenho conta do Jira vinculada
  Quando abro "Minha conta", clico em "Vincular conta do Jira" e autorizo na Atlassian
  Então vejo "Conta do Jira vinculada."
  E as tarefas atribuídas a essa conta aparecem no /issue-pilot:list

Cenário: Conta de outro site
  Dado que autorizei com uma conta que não existe no Jira conectado ao tenant
  Então o vínculo é recusado e nada é gravado

Cenário: Admin não informa conta de ninguém
  Dado que sou Tenant Admin
  Então vejo se cada usuário tem a conta vinculada, sem poder editá-la
```

**Regras de negócio**
- Todo vínculo de conta externa é feito pelo próprio usuário, pelo login no fornecedor. O token do usuário não é guardado.
- Uma conta externa pertence a no máximo um usuário do tenant. Desativar o usuário solta os vínculos dele.

---

### RF-030 — Primeiros passos por papel

- **Prioridade:** MVP
- **Persona:** P2, P3, P4
- **História:** Como usuário no primeiro acesso, quero ver o que preciso fazer, conforme o que posso fazer no Issue-Pilot.

**Critérios de aceite**

```gherkin
Cenário: Developer no primeiro acesso
  Dado que sou Developer e acabei de aceitar o convite
  Quando entro no console
  Então vejo "Primeiros passos" com: vincular a conta do Jira, instalar o plugin e fazer login no CLI, conferir o repositório

Cenário: Passo feito fica marcado
  Dado que vinculei a conta do Jira
  Quando volto ao Início
  Então o passo aparece como feito

Cenário: Dispensar
  Quando clico em "Dispensar"
  Então a lista não aparece mais para mim
```

**Regras de negócio**
- Quem tem `audit.read` vê o passo "Conhecer a Auditoria" (feature 015).
- Os passos saem das permissões efetivas do usuário. O Tenant Admin vê o Onboarding guiado (RF-013) enquanto ele não termina.

---

### RF-027 — Analytics e relatórios

- **Prioridade:** Depois
- **Persona:** Gestão / Diretoria
- **História:** Como gestor, quero dashboards e relatórios de fluxo, qualidade, conformidade e custo.

**Critérios de aceite**

```gherkin
Cenário: Fora do MVP
  Dado o MVP
  Então nenhum dashboard é implementado, mas todos os eventos necessários são registrados (RF-014, RF-025)
```

**Regras de negócio (para quando for implementado)**
- Métricas agregadas por equipe por padrão; dados por pessoa só se o tenant habilitar (LGPD).
- O MVP já grava tokens de IA consumidos no servidor por tarefa (`ai_usage_records`).

---

### RF-028 — Agente code-quality

- **Prioridade:** Depois
- **Persona:** P2
- **História:** Como Tech Lead, quero um gate de complexidade, duplicação, legibilidade e cobertura, configurável como bloqueante.

**Critérios de aceite**

```gherkin
Cenário: Fora do MVP
  Dado o MVP
  Então o gate code-quality não roda
```

## 5. Notificações e comunicações

| Evento | Canal | Destinatário | Conteúdo |
|---|---|---|---|
| Convite para o tenant | e-mail (WorkOS) | pessoa convidada | link para aceitar o convite |
| Tarefa falhou na Definition of Ready | comentário no Jira | PO (autor da tarefa) | lista de campos faltando |
| Feedback aceito | comentário no Jira | participantes da tarefa | texto do feedback, autor = dev, versão da spec gerada |
| Feedback com mudança de escopo | comentário no Jira | PO | mudança proposta e o que precisa ser validado |
| Override pedido | comentário no Jira + badge em "Aprovações pendentes" | Tech Leads e Admins | regra, justificativa, link para o console |
| Override aprovado | comentário no Jira | participantes da tarefa | regra, justificativa, quem aprovou |
| Transição de estado | status/label no Jira | quadro da equipe | status mapeado |
| Tarefa escalada | comentário no Jira + `/issue-pilot:status` | dev atribuído | relatório dos gates que falharam |
| PR aberto | descrição do PR + comentário no Jira | revisor e participantes | link do PR, ACs, resultado dos gates |

## 6. Integrações externas

| Serviço | Para quê | Obrigatório no MVP? |
|---|---|---|
| Jira (Atlassian Cloud) | ler tarefas, comentar, transicionar, aplicar labels, webhooks | Sim |
| GitHub | listar repositórios, ler `CLAUDE.md`, criar branch, abrir PR draft, marcar pronto, webhooks de review e merge | Sim |
| WorkOS AuthKit | login do console, organizações, convites | Sim |
| Voyage AI | embeddings da base de conhecimento (`voyage-3.5`) | Sim |
| Claude API (Anthropic) | validação de conflito e sugestão de regras no servidor | Sim |
| AWS (sa-east-1) | hospedagem, RDS, ElastiCache, S3, KMS, Secrets Manager | Sim |
| Claude Code (máquina do dev) | geração de spec e código, agentes | Sim |

## 7. Decisões tomadas

Todas as perguntas em aberto foram respondidas em 2026-12-01 (Luigi). Novas dúvidas entram aqui como `- [ ]`.

| # | Pergunta | Decisão |
|---|---|---|
| D1–D5 | IA, spec, comandos, stack, auth | ADRs 0001–0005 |
| D6 / Q2 | Feedback que muda escopo | Vai para `needs_info` (novas transições `spec_review`/`impl_review` → `needs_info`). Quem decide é configurável por tenant: `po_only` (padrão) ou `po_or_tech_lead` (RF-020) |
| D7 | PR como draft | Sempre draft no MVP |
| D8 | Limite e gates bloqueantes | 3 iterações por padrão (1–10 por tenant); bloqueantes: `test-runner`, `code-reviewer` (critical), `security-auditor`, `acceptance-verifier` |
| D9 | Quem paga a IA | Spec e código: licença de Claude Code do dev. IA do servidor (Claude API, Voyage): inclusa na plataforma. Tokens do servidor gravados por tarefa |
| D10 | Mudanças pedidas pelo revisor | Viram feedback automático (origem `reviewer`), validado no servidor, com delta na spec |
| D11 | Template do `CLAUDE.md` | Único, com 6 seções obrigatórias detectadas por título (RF-012) |
| D12 | Métricas por pessoa | Pós-MVP; agregado por equipe por padrão, por pessoa só se o tenant habilitar |
| Q1 | Entrada na pipeline | Label de opt-in `issue-pilot` em projeto Jira mapeado; DoR por webhook e no `list` |
| Q3 | `escalated → spec_generating` | `/issue-pilot:spec` aceita `escalated` |
| Q4 | Fluxo de override | `/issue-pilot:feedback --request-override "<justificativa>"`; decisão no console em "Aprovações pendentes" |
| Q5 | Justificativa de `warning` | `/issue-pilot:feedback --justify "<motivo>"`; vai ao comentário e à auditoria |
| Q6 | Onde roda a validação de conflito | No servidor, com Claude API (ADR-0007) |
| Q7 | Sugestão de regras | No worker, com Claude API, após a indexação (ADR-0007) |
| Q8 | Equipe | Sem entidade no MVP; `team_id` reservado |
| Q9 | Vínculo de usuário Jira | Pelo próprio usuário, com login na Atlassian (RF-029, ADR-0016, 2026-12-15); por e-mail, quando o Jira o expõe. Substitui "fallback manual pelo Admin" |
| Q10 | `pr-writer` | Entra no MVP |
| Q11 | Hook | Bloqueia push e abertura de PR sem gates; commits livres |
| Q12 | Criação de tenant | Só Platform Admin, por script de operação |
| Q13 | Embeddings e KMS | Voyage AI `voyage-3.5` (1024 dims); AWS KMS (ADR-0007, ADR-0006) |
| Q14 | Hospedagem | AWS sa-east-1, Terraform, Secrets Manager (ADR-0006) |

Casos de borda decididos: PR fechado sem merge → `escalated`; mudanças após revisão passam de novo por gates, CP2 e CP3 reaproveitando o PR; revisor não precisa ser usuário; tarefa editada no Jira só é revalidada em `needs_info`/`ready`; status mudado à mão no Jira é reaplicado pelo worker.

Perguntas em aberto:

- [ ] **Modelo de precificação (registrada em 2026-12-10).** Billing está fora do MVP (`00-visao.md`), mas o preço precisa estar definido antes do lançamento. O que já está decidido (D9): a licença de Claude Code de cada dev é do cliente; a IA do servidor (Claude API e Voyage AI) entra no preço da plataforma. Falta decidir: (a) a unidade de cobrança (por dev ativo/mês, por tenant, por tarefa ou híbrido); (b) o valor, a partir do custo médio de IA por tarefa medido em `ai_usage_records` nos pilotos; (c) se há limite de uso justo de IA do servidor por tenant, já que o teto de APIs de US$ 150/mês (`requisitos-nao-funcionais.md`) não comporta vários clientes ativos; (d) como a exigência de Claude Code próprio aparece na proposta comercial, depois de conferir os termos comerciais da Anthropic.
- [ ] **Reaproveitamento do JWT do webhook do Jira (registrada em 2026-12-10, revisão da 009).** O JWT da entrega não cobre o corpo nem o identificador e vale 15 minutos (ADR-0012, "Risco aceito"). Quem capturar um JWT pode reenviá-lo com outro corpo, inclusive com `matchedWebhookIds` de outro tenant do mesmo site, e gravar entregas novas em `webhook_deliveries` a cada identificador inventado. Hoje o impacto é uma sincronização a mais ou uma entrega gravada à toa. Falta decidir, antes da produção: implementar a trava por `jti` no Redis até o `exp` (aceitar cada `jti` uma vez, ou só com o mesmo identificador e o mesmo hash do corpo), ou manter o risco aceito.
