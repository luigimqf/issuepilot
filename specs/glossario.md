# Glossário do domínio

> A mesma palavra no PRD, no código, no banco e na interface. O agente usa o nome da coluna "Código" para classes, tabelas e variáveis.

## Organização e acesso

| Termo (UI, pt-BR) | Código (inglês) | Definição | Não confundir com |
|---|---|---|---|
| Tenant / Empresa | `Tenant` | Empresa cliente; unidade de isolamento de dados. Todo dado pertence a exatamente um tenant. | "Projeto" (subdivisão de um tenant) |
| Projeto | `Project` | Agrupamento dentro do tenant (workspace), ligado a um projeto do issue tracker e a um ou mais repositórios. | "Repositório" |
| Repositório | `Repository` | Repositório Git vinculado a um projeto. Precisa ter `CLAUDE.md` válido. | "Repositório local" (cópia na máquina do dev) |
| Usuário | `User` | Pessoa com acesso a um tenant. Um mesmo e-mail em dois tenants corresponde a dois `User` distintos. | "Platform Admin" |
| Papel | `Role` | Conjunto de permissões. No MVP: `tenant_admin`, `tech_lead`, `po`, `developer`, `auditor`. | "Permissão" |
| Permissão | `Permission` | Ação atômica autorizável (ex. `rules.manage`). Papéis combinam permissões. | "Papel" |
| Atribuição de papel | `RoleAssignment` | Liga um usuário a um papel, no tenant inteiro ou restrito a um projeto. | — |
| Convite | `Invitation` | Convite por e-mail para entrar no tenant com papéis definidos. | — |
| Platform Admin | `PlatformAdmin` | Operador do Issue-Pilot. Gerencia tenants; não vê dados de negócio por padrão. | "Tenant Admin" |
| Conta vinculada | `LinkedAccount` | Conta da pessoa num fornecedor externo (hoje, só o Jira), vinculada por ela mesma em Minha conta, com login no fornecedor, ou pelo sistema, pelo e-mail. É o que liga as tarefas do Jira ao `User`. | "Integração" (conexão da empresa) |
| Primeiros passos | `FirstSteps` | Lista no Início com o que a pessoa precisa fazer ou conhecer, conforme as permissões dela. | "Onboarding guiado" (configuração da empresa, só do Tenant Admin) |
| Token de CLI | `CliToken` | Credencial do dev para o plugin/MCP server, emitida via device flow. No console aparece como "Dispositivo" (tela Meus dispositivos), com o rótulo da máquina. | "Credencial de integração" |

## Configuração do tenant

| Termo (UI, pt-BR) | Código (inglês) | Definição | Não confundir com |
|---|---|---|---|
| Integração | `Integration` | Conexão com um fornecedor externo (Jira, GitHub), com credenciais criptografadas. | "Adapter" (implementação no código) |
| Adapter | `IssueTrackerProvider`, `GitProvider`, `WebhookHandler` | Interface do domínio que isola um fornecedor. O domínio nunca importa um fornecedor diretamente. | "Integração" (configuração salva) |
| Chave de dados do tenant | `TenantDataKey` | Chave AES-256 de um tenant, guardada cifrada pela chave-mestra (KMS), que cifra as credenciais das integrações dele (envelope encryption). | "Chave-mestra" (a do KMS, uma por ambiente) |
| Mapeamento de status | `StatusMapping` | Liga cada estado interno a um status e/ou labels da ferramenta de tarefas. | "Estado da tarefa" |
| Perfil da empresa | `CompanyProfile` | Dados da empresa, glossário de domínio, Definition of Ready e de Done, padrão de PR. | "Perfil do projeto" |
| Perfil do projeto | `ProjectProfile` | Stack, comandos de teste/lint/typecheck/build e convenções de branch, commit e PR de um projeto. | "Perfil da empresa" |
| Perfil do repositório | `RepositoryProfile` | Stack e comandos próprios de um repositório, que substituem por inteiro os do perfil do projeto naquele repositório. | "Perfil do projeto" (vale para os repositórios sem perfil próprio) |
| Template de tarefa | `IssueTemplate` | Formulário por tipo de tarefa (campos, obrigatórios, exemplos) que o PO segue no issue tracker. | "Template do `CLAUDE.md`" |
| Tipo de tarefa | `IssueType` | `feature`, `bug`, `chore`, `spike`. | "Categoria de regra" |
| Definition of Ready | `DefinitionOfReady` | Critérios que uma tarefa precisa cumprir para entrar na pipeline. | "Definition of Done" |
| Definition of Done | `DefinitionOfDone` | Critérios para uma entrega ser considerada concluída. | "Definition of Ready" |
| Arquivo de referência do projeto | `CLAUDE.md` (`claudeMd*` em campos) | Arquivo na raiz do repositório com arquitetura, convenções e exemplos de referência. Obrigatório. | `CLAUDE.md` deste próprio repositório |
| Saúde da configuração | `HealthCheck` / `HealthReport` | Conjunto de checagens (ok, aviso, faltando) usado por `/issue-pilot:doc` e pela tela de Saúde. | "GET /health" (saúde técnica do serviço) |

## Regras e conhecimento

| Termo (UI, pt-BR) | Código (inglês) | Definição | Não confundir com |
|---|---|---|---|
| Regra | `Rule` | Restrição estruturada da empresa, com escopo, categoria, severidade e versão. Regras bloqueiam. | "Conhecimento" (orienta) |
| Versão da regra | `RuleVersion` | Retrato imutável de uma regra; é o que a spec e a auditoria citam. | — |
| Severidade | `RuleSeverity` | `blocker` (impede spec/feedback/merge), `warning` (exige justificativa), `info` (orientação). | "Bloqueante" de quality gate |
| Categoria de regra | `RuleCategory` | `compliance`, `security`, `architecture`, `code`, `business`. | "Tipo de documento" |
| Escopo | `Scope` | Onde algo vale: `tenant`, `project` ou `repository`. | — |
| Regra sugerida | `Rule` com `status = suggested` | Regra proposta pela IA a partir de um documento; só vale após aprovação de Tech Lead ou Admin. | "Regra ativa" |
| Conhecimento / Documento | `KnowledgeDocument` | Documento livre da empresa indexado para busca (RAG). Orienta a spec; na validação de um feedback, um trecho que o feedback contraria também barra (como regra `blocker`) e aceita override. | "Regra" |
| Versão do documento | `KnowledgeDocumentVersion` | Arquivo enviado em uma versão específica, com status de ingestão. | — |
| Trecho | `KnowledgeChunk` | Pedaço de um documento com embedding, usado na busca por similaridade. | — |
| Citação | `SourceCitation` | Referência a documento + versão (ou regra + versão) usada em uma spec ou resposta. | — |
| Conflito de regra | `RuleConflict` | Resultado da validação: o feedback ou a spec fere uma regra, ou o feedback contraria um trecho da base de conhecimento. Sempre cita a regra e a versão, ou o documento e a versão. | — |
| Override | `Override` | Aprovação explícita, por Tech Lead ou Tenant Admin, para seguir apesar de um conflito com regra. Sempre auditado. | "Feedback aceito" |

## Pipeline

| Termo (UI, pt-BR) | Código (inglês) | Definição | Não confundir com |
|---|---|---|---|
| Tarefa | `Issue` | Item de trabalho vindo do issue tracker (feature, bug, chore, spike), espelhado no Issue-Pilot com um estado interno. | "Tarefa do plano" (`PlanTask`) |
| Estado da tarefa | `IssueState` | Um dos 12 estados internos da pipeline (ver abaixo). | "Status" da ferramenta do cliente |
| Status externo | `externalStatus` | Status/label na ferramenta do cliente, derivado do estado via mapeamento. | "Estado da tarefa" |
| Spec | `Spec` | Documento versionado com contexto, regras aplicáveis, design técnico, plano e histórico. | "Spec de feature" deste repositório (`specs/features/`) |
| Versão da spec | `SpecVersion` | Retrato imutável da spec; cada feedback aceito gera uma nova. | — |
| Critério de aceite | `AcceptanceCriterion` | Critério numerado `AC-n` dentro da spec. | — |
| Plano | `Plan` | Lista de tarefas do plano dentro da spec. | — |
| Tarefa do plano | `PlanTask` | Tarefa atômica `T-n` com descrição, ACs cobertos, testes esperados e status `pending`, `done` ou `invalidated`. A invalidada que já tinha sido concluída é revertida na próxima execução, e a reversão fica registrada (data e commit). | "Tarefa" (`Issue`) |
| Checkpoint | `Checkpoint` | Ponto em que a pipeline para e espera aprovação humana: `plan` (CP1), `implementation` (CP2), `pull_request` (CP3). | "Quality gate" |
| Quality gate | `QualityGate` | Verificação automática que precisa passar antes do checkpoint 2. | "Checkpoint" |
| Execução de gate | `GateRun` | Resultado de um agente de gate em uma iteração (passou, falhou, erro, achados). | — |
| Iteração | `iteration` | Rodada de gates de uma tarefa, contada a partir de 1 dentro do ciclo: abre em `implementing → quality_check`. O limite padrão é 3 por tenant. Em `implementing`, a iteração em curso é a próxima. | "Ciclo de gates" |
| Ciclo de gates | `gateCycle` | Conjunto de iterações desde a última entrada em `implementing` vinda de checkpoint ou de `escalated`; a contagem de iterações recomeça em cada ciclo. | "Iteração" |
| Feedback | `Feedback` | Texto do dev (ou do revisor terceiro) em um checkpoint; passa pela validação de conflito. | "Comentário" no issue tracker |
| Feedback liberado | `FeedbackRelease` | Feedback que pode virar versão da spec: aceito, com todos os overrides aprovados (`overridden`), ou com a mudança de escopo aprovada. | "Feedback aplicado" (já virou versão) |
| Pendente de aplicação | `pendingApplication` / `PendingFeedback` | Feedback liberado que ainda espera a versão que o aplica: sem versão, com a tarefa num estado em que ele ainda cabe, e sem versão da spec salva depois dele. Quem aplica é o dev (`save_spec` com o `feedbackId`). | "Aprovações pendentes" (decisão no console) |
| Perder a vez | — | Um feedback liberado deixa de estar pendente de aplicação quando a tarefa sai do checkpoint dele ou uma versão da spec é salva depois dele sem aplicá-lo. Não aceita mais pedido nem aprovação de override. | "Feedback recusado" |
| Delta | `Delta` | Mudança na spec gerada por feedback aceito; é o que a próxima implementação executa. | — |
| Mudança de escopo | `ScopeChange` | Feedback que altera critério de aceite ou regra de negócio; leva a tarefa a `needs_info` e é decidido pelo PO (ou Tech Lead, se o tenant permitir). | "Feedback aceito" |
| Aprovações pendentes | `PendingApprovals` | Tela do console com overrides e mudanças de escopo aguardando decisão. | "Checkpoint" |
| Label de opt-in | `issue-pilot` (label) | Label do Jira que faz uma tarefa de projeto mapeado entrar na pipeline. | "Label de status" (`ip:<estado>`) |
| Consumo de IA | `AiUsageRecord` | Tokens consumidos pela IA do servidor, por tarefa e operação. | — |
| Achado de consistência | `ConsistencyFinding` | Conflito detectado entre regras, ou entre `CLAUDE.md` e regra; aparece como aviso na saúde da configuração. Na API, o achado visto a partir de uma das regras é `RuleConsistencyWarning` (em `Rule.conflicts`). | "Conflito de regra" (de feedback/spec) |
| Agente | `Agent` | Subagente do plugin: `spec-writer`, `rule-guardian`, `implementer`, `test-runner`, `code-reviewer`, `security-auditor`, `acceptance-verifier`, `pr-writer`. | "Ator" do evento |
| Pull request | `PullRequest` | PR aberto pela IA como draft no GitHub, ligado à tarefa. | — |
| Evento de domínio | `DomainEvent` | Registro append-only de tudo o que acontece (transição, checkpoint, feedback, gate, override), com ator, tenant, projeto e tarefa. Alimenta auditoria e analytics. | "Log técnico" da aplicação |
| Ator | `actor` | Quem gerou um evento: `user`, `agent`, `system` ou `webhook`. | "Agente" |

## Estados e ciclos de vida

### Tarefa (`IssueState`)

```
Caminho principal:
  needs_info → ready → spec_generating → spec_review → spec_approved → implementing
             → quality_check → impl_review → pr_draft → in_code_review → done

Retornos:
  ready          → needs_info        (tarefa editada no Jira deixa de cumprir a DoR)
  spec_review    → spec_generating   (feedback aceito no CP1)
  quality_check  → implementing      (gate falhou, abaixo do limite)
  quality_check  → escalated         (gate falhou com o limite estourado, ou não pôde rodar)
  impl_review    → implementing      (feedback aceito no CP2)
  in_code_review → implementing      (revisor pediu mudanças e o dev rodou /issue-pilot:dev)
  in_code_review → escalated         (PR fechado sem merge)
  pr_draft | implementing | quality_check | impl_review | escalated | needs_info → done
                                     (PR mergeado fora da revisão)
  spec_review    → needs_info        (feedback muda escopo)
  impl_review    → needs_info        (feedback muda escopo)
  needs_info     → spec_review | impl_review   (mudança de escopo recusada: volta ao checkpoint)
  spec_generating → ready | spec_review | escalated   (timeout de 2 h: volta ao estado anterior)
  escalated      → implementing | spec_generating
```

| De | Para | Gatilho | Quem pode |
|---|---|---|---|
| (entrada) | `needs_info` ou `ready` | Tarefa com label `issue-pilot` em projeto mapeado + validação da Definition of Ready | sistema |
| `needs_info` | `ready` | DoR passa após o PO completar a tarefa, ou mudança de escopo aprovada no console com a DoR passando | sistema / PO / Tech Lead¹ |
| `needs_info` | `spec_review` ou `impl_review` (o checkpoint de onde veio o feedback) | mudança de escopo recusada no console com a DoR passando | PO / Tech Lead¹ |
| `ready` | `needs_info` | Tarefa editada no Jira deixa de cumprir a Definition of Ready (feature 010) | sistema |
| `ready` | `spec_generating` | `/issue-pilot:spec` | Developer, Tech Lead |
| `spec_generating` | `spec_review` | spec salva (`save_spec`) | agente `spec-writer` |
| `spec_generating` | estado anterior (`ready`, `spec_review` ou `escalated`) | 2 h sem salvar spec | sistema |
| `spec_review` | `spec_generating` | feedback aceito no CP1 ou `/issue-pilot:spec` (regenerar) | Developer, Tech Lead |
| `spec_review` | `spec_approved` | `/issue-pilot:approve` | Developer, Tech Lead |
| `spec_review` | `needs_info` | feedback classificado como mudança de escopo | sistema |
| `spec_approved` | `implementing` | `/issue-pilot:dev` | Developer, Tech Lead |
| `implementing` | `quality_check` | implementação concluída | agente `implementer` |
| `quality_check` | `implementing` | gate bloqueante falhou e iteração < limite | sistema |
| `quality_check` | `impl_review` | todos os gates bloqueantes passaram | sistema |
| `quality_check` | `escalated` | gate falhou e iteração ≥ limite, ou algum gate terminou em `error` | sistema |
| `impl_review` | `implementing` | feedback aceito no CP2, ao salvar o delta na spec (`save_spec`) | Developer, Tech Lead |
| `impl_review` | `pr_draft` | `/issue-pilot:approve` (abre o PR draft ou reaproveita o existente) | Developer, Tech Lead |
| `impl_review` | `needs_info` | feedback classificado como mudança de escopo | sistema |
| `pr_draft` | `in_code_review` | `/issue-pilot:approve` (marca pronto para revisão) | Developer, Tech Lead |
| `in_code_review` | `implementing` | `/issue-pilot:dev` depois de o revisor pedir mudanças (PR em `changes_requested`); o webhook só grava os comentários como feedback de origem `reviewer`, e o delta nasce nesse `/issue-pilot:dev` | Developer, Tech Lead |
| `in_code_review` | `escalated` | PR fechado sem merge (webhook) | webhook |
| `in_code_review` | `done` | PR mergeado (webhook) | webhook |
| `pr_draft`, `implementing`, `quality_check`, `impl_review`, `escalated` ou `needs_info` | `done` | PR da tarefa mergeado fora da revisão (webhook; feature 014, seis transições) | webhook |
| `escalated` | `implementing` | `/issue-pilot:dev` | Developer, Tech Lead |
| `escalated` | `spec_generating` | `/issue-pilot:spec` | Developer, Tech Lead |

- Toda transição atualiza o status no issue tracker conforme o mapeamento do tenant e grava um `DomainEvent`.
- Transições não listadas são recusadas com erro `INVALID_TRANSITION`.
- ¹ Tech Lead só quando o tenant configura `scopeChangeApprover = po_or_tech_lead`.

### Versão da spec (`SpecVersion`)

```
v1 (gerada) ─► v2 (feedback aceito) ─► ... ─► vN (aprovada no CP1)
```

- Versões são imutáveis; a aprovação marca qual versão foi aprovada e por quem.

### Tarefa do plano (`PlanTask`)

```
pending ──► done
   │          │
   └──────────┴──► invalidated (por feedback aceito)
```

- Tarefa invalidada não muda mais de status. Se já tinha sido concluída, a próxima execução a reverte e registra a reversão; "refazer" é sempre uma tarefa nova.

### Regra (`Rule`)

```
suggested ──(aprovada por Tech Lead/Admin)──► active ──► archived
     └──(recusada)──► rejected
```

### Versão de documento (`KnowledgeDocumentVersion.ingestionStatus`)

```
pending ──► processing ──► indexed
                    └────► failed
```

### Override (`Override`)

```
requested ──► approved
          └─► denied
```

- Um pedido por regra (ou documento) bloqueante do feedback. O feedback só é liberado com todos aprovados; um negado fecha os demais como negados.
- A aprovação libera o feedback; quem o aplica é o dev, com `/issue-pilot:feedback --id <id> --apply`.

### Mudança de escopo (`ScopeChange`)

```
pending ──► approved   (PO, ou Tech Lead se permitido, no console)
        ├─► rejected   (idem; escopo mantido)
        └─► resolved_in_tracker (PO editou a tarefa no Jira e a DoR passou)
```

- Decidida no console com a DoR falhando, a tarefa fica em `needs_info` até a DoR passar.
