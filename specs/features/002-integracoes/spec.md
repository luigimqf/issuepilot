# Feature 002 — Integrações (Jira, GitHub) e mapeamento de status

- **Requisitos do PRD:** RF-005, RF-006
- **Status:** concluída — em 2026-12-04; correções da segunda revisão e da terceira revisão (troca de site do Jira, Fase G das tarefas) em 2026-12-05
- **Aprovada por / em:** Luigi, 2026-12-04

## Objetivo

Permitir que o Tenant Admin conecte Jira e GitHub por OAuth/instalação, sem lidar com tokens, e que o Admin ou o PO liguem cada estado da pipeline a um status ou label do Jira. Cria as interfaces `IssueTrackerProvider`, `GitProvider` e `WebhookHandler` e os adapters do MVP.

## Escopo

**Inclui**
- Interfaces em `packages/integrations` conforme o documento de visão:
  - `IssueTrackerProvider`: `listAssignedIssues(user, filters)`, `getIssue(id)`, `addComment(id, body)`, `transition(id, status)`, `setLabels(id, labels)`, `validateTemplate(issue)`, mais `listStatuses(projectKey)`.
  - `GitProvider`: `listRepositories`, `getFile(repo, path, ref)`, `createBranch`, `openPullRequest({ draft })`, `markReadyForReview`, `getReviewStatus`, `listReviewComments`.
  - `WebhookHandler`: `verify(request)`, `toDomainEvents(payload)`.
- Adapters `jira` (OAuth 2.0 3LO da Atlassian) e `github` (GitHub App).
- Criptografia de credenciais por tenant (envelope encryption).
- Webhook do Jira filtrado pelos projetos mapeados (`project IN (<chaves>)`): registrado ao conectar se já houver projeto com chave do Jira, refeito quando esse conjunto muda (a feature 003 aciona) e renovado antes de expirar (30 dias).
- Tela **Integrações**: conectar, testar conexão, desconectar.
- Tela **Mapeamento de status**: para cada um dos 12 estados, escolher status do Jira e/ou labels; padrão do tenant e sobreposição por projeto.
- Fakes dos adapters para testes.
- Seed do mapeamento padrão só com labels (`ip:<estado>` para os 12 estados) na criação do tenant, com backfill para tenants já existentes.

**Não inclui**
- Outros fornecedores (ClickUp, Linear, GitLab etc.).
- Processamento dos webhooks recebidos (feature 009) e transições efetivas (feature 009).

## Comportamento esperado

```gherkin
Funcionalidade: Integrações e mapeamento de status

  Cenário: Conectar Jira
    Dado que sou Tenant Admin
    Quando clico em "Conectar Jira" e autorizo no Jira
    Então volto à tela de Integrações com "Jira conectado."
    E a integração aparece como "Conectada" com o site do Jira
    E um evento "integration.connected" é gravado

  Cenário: Credenciais nunca saem da API
    Dado uma integração conectada
    Quando chamo GET /integrations
    Então a resposta não contém token nem segredo

  Cenário: Autorização cancelada no fornecedor
    Quando cancelo a autorização na tela do Jira
    Então volto à tela de Integrações com "A conexão com o Jira foi cancelada."

  Cenário: Escopos insuficientes
    Dado que o Jira concedeu escopos a menos
    Quando a conexão termina
    Então a integração fica "Com erro" listando os escopos que faltam

  Cenário: Testar conexão com token revogado
    Dado uma integração com Jira cujo token foi revogado
    Quando clico em "Testar conexão"
    Então vejo "Não foi possível acessar o Jira. Reconecte a integração."

  Cenário: Instalar GitHub App
    Quando clico em "Conectar GitHub" e instalo o app na organização "acme"
    Então a integração GitHub aparece como "Conectada"

  Cenário: Instalação do GitHub já conectada a outro tenant
    Dado que a instalação do GitHub App na organização "acme" já está conectada a outro tenant
    Quando instalo o app na organização "acme" pelo meu tenant
    Então volto à tela de Integrações com "Esta instalação do GitHub já está conectada a outra conta do issue-pilot."
    E nenhuma integração GitHub é gravada no meu tenant

  Cenário: Pedido de instalação do GitHub aguardando o dono da organização
    Dado que não sou dono da organização "acme" no GitHub
    Quando clico em "Conectar GitHub" e peço a instalação do app
    Então volto à tela de Integrações com "Pedido enviado ao dono da organização no GitHub. Depois da aprovação, clique em Conectar GitHub de novo."
    E a integração GitHub continua não conectada

  Cenário: Desconectar o GitHub desinstala o app
    Dado o GitHub conectado na organização "acme"
    Quando clico em "Desconectar" e confirmo
    Então o app do issue-pilot é desinstalado da organização "acme"
    E a integração aparece como "Desconectada"
    E um evento "integration.disconnected" é gravado

  Cenário: Webhook do Jira só para projetos mapeados
    Dado o Jira conectado
    E os projetos "PAG" e "CRM" mapeados no tenant
    Quando o webhook do Jira é registrado
    Então o filtro do webhook é "project IN (PAG, CRM)"

  Cenário: Apenas admin conecta
    Dado que sou PO
    Quando chamo POST /integrations/jira/oauth/start
    Então recebo 403 com code "FORBIDDEN"

  Cenário: Mapear estado para status e label
    Dado o Jira conectado
    Quando ligo "spec_review" ao status "Em análise" com a label "ip:spec-review" e salvo
    Então vejo "Mapeamento salvo."
    E GET /status-mappings devolve esse mapeamento

  Cenário: Estado sem status e sem label
    Quando tento salvar "quality_check" sem status e sem label
    Então vejo "Escolha um status ou informe ao menos uma label."

  Cenário: Mapeamento padrão do tenant precisa dos 12 estados
    Quando salvo o mapeamento padrão do tenant só com "spec_review"
    Então recebo 400 com a mensagem "O mapeamento padrão precisa ter os 12 estados."
    E o mapeamento padrão continua com os 12 estados

  Cenário: Conta do Jira com acesso a mais de um site
    Dado que minha conta do Jira tem acesso a dois sites e nenhum está conectado no tenant
    Quando clico em "Conectar Jira" e autorizo no Jira
    Então volto à tela de Integrações com "Sua conta do Jira tem acesso a mais de um site. Remova o acesso do issue-pilot aos outros sites em id.atlassian.com e conecte de novo."
    E nenhuma integração Jira é gravada no meu tenant

  Cenário: Reconexão do Jira com uma conta sem acesso ao site conectado
    Dado o Jira com erro no site "acme.atlassian.net"
    E que minha conta do Jira só tem acesso ao site "beta.atlassian.net"
    Quando clico em "Reconectar" e autorizo no Jira
    Então volto à tela de Integrações com "Esta conta do Jira não tem acesso ao site já conectado (acme.atlassian.net). Para trocar de site, desconecte o Jira e conecte de novo."
    E a integração Jira continua no site "acme.atlassian.net"

  Cenário: Conectar o Jira em outro site depois de desconectar
    Dado o padrão do tenant "spec_review" → "Em análise", sem labels
    E o Jira desconectado do site "acme.atlassian.net"
    E que minha conta do Jira só tem acesso ao site "beta.atlassian.net"
    Quando clico em "Conectar Jira" e autorizo no Jira
    Então volto à tela de Integrações com "Jira conectado no site beta.atlassian.net. Os status do mapeamento eram do site anterior e foram limpos; escolha os status de novo em Mapeamento de status."
    E "spec_review" fica sem status e com a label "ip:spec_review"

  Cenário: Labels continuam salváveis com o Jira desconectado
    Dado o padrão do tenant "spec_review" → "Em análise"
    E o Jira desconectado
    Quando adiciono a label "pronta" em "ready" e salvo
    Então vejo "Mapeamento salvo."
    E "spec_review" continua com o status "Em análise"

  Cenário: Mapeamento por projeto sobrepõe o do tenant
    Dado o padrão do tenant "spec_review" → "Em análise"
    E o projeto "Pagamentos" com "spec_review" → "Revisão técnica"
    Quando consulto o mapeamento efetivo de "Pagamentos"
    Então "spec_review" aponta para "Revisão técnica"
```

## Interface

- **Telas/mockups:** `design/telas/integracoes.html`, `design/telas/mapeamento-de-status.html` (aprovados em 2026-12-04)
- **Endpoints (do contrato):** `GET /integrations`, `POST /integrations/{provider}/oauth/start`, `GET /integrations/{provider}/oauth/callback`, `POST /integrations/{integrationId}/test`, `DELETE /integrations/{integrationId}`, `GET /integrations/issue-tracker/statuses`, `GET|PUT /status-mappings`
- **Entidades afetadas:** `Integration`, `StatusMapping`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Botão Jira | Conectar Jira |
| Botão GitHub | Conectar GitHub |
| Ajuda da tela | Conecte as ferramentas que sua equipe já usa. Você não precisa copiar tokens: autorize na própria ferramenta. |
| Sucesso | {Fornecedor} conectado. |
| Cancelado | A conexão com o {Fornecedor} foi cancelada. |
| Teste falhou | Não foi possível acessar o {Fornecedor}. Reconecte a integração. |
| Escopos faltando | Faltam permissões: {escopos}. Reconecte e aceite todas as permissões. |
| Botão desconectar | Desconectar |
| Confirmação desconectar | A pipeline vai parar de sincronizar com o {Fornecedor}. Deseja continuar? |
| Confirmação desconectar (GitHub) | A pipeline vai parar de sincronizar com o GitHub e o app do issue-pilot será desinstalado da organização {organização}. Deseja continuar? |
| Instalação em uso (GitHub) | Esta instalação do GitHub já está conectada a outra conta do issue-pilot. |
| Pedido de instalação (GitHub) | Pedido enviado ao dono da organização no GitHub. Depois da aprovação, clique em Conectar GitHub de novo. |
| Mapeamento salvo | Mapeamento salvo. |
| Mapeamento inválido | Escolha um status ou informe ao menos uma label. |
| Falha ao conectar (`resultado=erro`) | Não foi possível conectar o {Fornecedor}. Tente de novo. |
| Falha ao conectar sem fornecedor reconhecido (`resultado=erro` sem `fornecedor`) | Não foi possível conectar a integração. Tente de novo. |
| Teste de conexão ok | Conexão com o {Fornecedor} funcionando. |
| Fornecedor fora do ar (424) | O {Fornecedor} não respondeu. Tente de novo em alguns minutos. |
| Título da confirmação de desconexão | Desconectar {Fornecedor}? |
| Botão reconectar (integração com erro) | Reconectar |
| Ajuda do mapeamento | Para cada estado da pipeline, escolha o status do Jira e as labels que o issue-pilot coloca na tarefa. Cada estado precisa de um status ou de ao menos uma label. |
| Mapeamento sem Jira conectado | Conecte o Jira para escolher os status. |
| Status desconhecido no Jira | Status não encontrado no Jira. |
| Label inválida | Label inválida: sem espaços e com até 100 caracteres. |
| Labels demais | No máximo 20 labels por estado. |
| Estado repetido | Estado repetido. |
| Mapeamento padrão incompleto | O mapeamento padrão precisa ter os 12 estados. |
| Vários sites do Jira (`resultado=varios_sites`) | Sua conta do Jira tem acesso a mais de um site. Remova o acesso do issue-pilot aos outros sites em id.atlassian.com e conecte de novo. |
| Outro site do Jira (`resultado=outro_site`) | Esta conta do Jira não tem acesso ao site já conectado ({site}). Para trocar de site, desconecte o Jira e conecte de novo. |
| Site do Jira trocado (`resultado=site_trocado`) | Jira conectado no site {site}. Os status do mapeamento eram do site anterior e foram limpos; escolha os status de novo em Mapeamento de status. |
| Título da tela Integrações | Integrações |
| Card do Jira (descrição) | Tarefas e status |
| Card do GitHub (descrição) | Repositórios e pull requests |
| Jira desconectado (ajuda do card) | Conecte o Jira para a pipeline ler as tarefas e atualizar o status. |
| GitHub desconectado (ajuda do card) | Instale o app do issue-pilot na organização do GitHub e escolha os repositórios. |
| Situação da integração | Conectada · Com erro · Desconectada |
| Rótulo da conta (Jira) | Site |
| Rótulo da conta (GitHub) | Organização |
| Rótulo de quem conectou | Conectada por (valor: {nome} · {data e hora}) |
| Rótulo do último teste | Último teste (valor: {data e hora} · ok, ou {data e hora} · falhou) |
| Integração nunca testada | Nunca testada |
| Botão testar | Testar conexão |
| Botão cancelar (confirmação de desconexão) | Cancelar |
| Título da tela Mapeamento de status | Mapeamento de status |
| Mapeamento sem Jira conectado (complemento e link) | Enquanto isso, a pipeline usa só as labels. · Ir para Integrações |
| Título da tabela do mapeamento | Estados da pipeline (contagem: {n} estados) |
| Colunas do mapeamento | Estado · Status do Jira · Labels |
| Opção sem status | Nenhum (só labels) |
| Opção de status que pertence a um só projeto do Jira (aprovado por Luigi em 2026-12-10) | {status} (projeto {chave}) |
| Ajuda das labels | Labels: sem espaços, até 100 caracteres; Enter adiciona. Repetidas são ignoradas. |
| Botão salvar mapeamento | Salvar |
| Botão descartar mapeamento | Descartar alterações |
| Jira inacessível no mapeamento, credencial perdida (424: revogada, sem permissão ou site removido) | Não foi possível acessar o Jira. Reconecte a integração. |
| Jira inacessível no mapeamento, indisponível (424: fora do ar ou limite de requisições) | O Jira não respondeu. Tente de novo em alguns minutos. |
| Sem permissão para a tela | Você não tem permissão para esta ação. |
| Rótulos dos estados | Aguardando PO (needs_info) · Pronta (ready) · Gerando spec (spec_generating) · Revisão do plano (spec_review) · Plano aprovado (spec_approved) · Implementando (implementing) · Verificando qualidade (quality_check) · Revisão da implementação (impl_review) · PR em rascunho (pr_draft) · Em code review (in_code_review) · Concluída (done) · Escalada (escalated) |

## Decisões registradas

- Só Jira Cloud no MVP (OAuth 2.0 3LO).
- Q13: credenciais criptografadas com AWS KMS (envelope encryption, chave de dados por tenant).
- Estados exibidos no mapeamento como "nome pt-BR (técnico)", ex. "Revisão do plano (spec_review)".
- O webhook do Jira assina criação e edição de tarefas (consumidos na feature 010), filtrado por `project IN (<chaves dos projetos mapeados>)`: webhooks dinâmicos do Jira não aceitam `labels` no JQL, e sem filtro chegariam tarefas de projetos fora da pipeline. Sem projeto mapeado, não há webhook; a 003 aciona o novo registro quando o conjunto muda (decisão do Luigi, 2026-12-04). O GitHub App assina push, pull_request e pull_request_review.
- Uma instalação do GitHub App pertence a um só tenant; instalação já conectada a outro tenant é recusada (decisão do Luigi, 2026-12-04).
- `setup_action=request` (membro sem permissão pede a instalação) não conecta; mostra o aviso de pedido enviado (decisão do Luigi, 2026-12-04).
- Desconectar o GitHub desinstala o app da organização pela API (`DELETE /app/installations/{id}`), porque o acesso de um GitHub App dura enquanto ele estiver instalado (decisão do Luigi, 2026-12-04).
- Na 002 a sobreposição do mapeamento por projeto existe na API e nos testes; o seletor de projeto da tela chega com a 003, dona de `GET /projects` (decisão do Luigi, 2026-12-04).
- Rotas de webhook (ADR-0008, decidido em 2026-12-04 ao aprovar a spec): o GitHub App entrega em `POST /webhooks/github` (URL e segredo únicos do app; tenant pela instalação); o Jira entrega em `POST /webhooks/jira/{integrationId}` (webhook registrado por integração, JWT assinado pelo app OAuth). Os webhooks do Jira expiram em 30 dias e o worker os renova. O processamento das entregas continua na feature 009.

- Na implementação (2026-12-04, textos aprovados com os mockups): desconectar o GitHub com falha na desinstalação (exceto instalação já removida) devolve 424 e não muda nada, porque marcar desconectada com o app instalado deixaria o acesso aberto; no Jira, a falha ao apagar o webhook não impede desconectar (o webhook expira em até 30 dias e entregas para integração desconectada são ignoradas). Escolher status sem Jira conectado ou com o Jira inacessível devolve 424; id de status que o Jira não lista devolve 400.
- `Integration` expõe `connectedAt` e `connectedBy {id, name}` para a tela mostrar "Conectada por" (coluna `integrations.connected_at`, migração 0003).
- O Jira entrega os webhooks com `Authorization: Bearer <JWT>` (HS256 com o client secret; claims anotadas no Registro da T27 para a 009).
- Na revisão (2026-12-04, decidido pelo Luigi): o `PUT /status-mappings` do padrão do tenant exige os 12 estados (400 "O mapeamento padrão precisa ter os 12 estados."); o de projeto continua aceitando só os estados que sobrepõe. Até 20 labels por estado.
- Na revisão (2026-12-04, decidido pelo Luigi): a Atlassian devolve todos os sites que a pessoa já autorizou para o app. Na reconexão vale o site já conectado no tenant; com um só site, ele; com mais de um e nenhum já conectado, nada é gravado e o console mostra o aviso de vários sites (`resultado=varios_sites`). "Com um só site, ele" vale só sem site conectado: com site conectado fora da lista, `outro_site` (terceira revisão).
- Na revisão (2026-12-04): o callback só conecta se quem iniciou continua ativo, com `integrations.manage` e com o tenant ativo; senão `resultado=erro`. Desconectar o Jira e sincronizar o webhook usam a mesma trava, e a sincronização e a renovação de webhooks só gravam em integração não desconectada (o webhook criado no meio de uma desconexão é apagado).
- Na segunda revisão (2026-12-05, decidido pelo Luigi): o `PUT /status-mappings` só consulta o Jira para status novos ou alterados; um status igual ao já salvo naquele estado e escopo passa sem consultar o Jira e mantém o `externalStatusName` gravado. Assim, com o Jira desconectado ou inacessível, as labels continuam salváveis. Status novo ou alterado sem Jira conectado ou com o Jira inacessível continua devolvendo 424 (declarado no contrato).
- Na segunda revisão (2026-12-05, decidido pelo Luigi): o `state` do OAuth/instalação fica ligado ao navegador de quem iniciou. Ao iniciar, o console grava um cookie httpOnly (`SameSite=Lax`) com o hash do `state`; o callback recusa com `resultado=erro`, sem gravar nada, se o cookie faltar ou não bater. Evita que a URL de autorização enviada a outra pessoa ligue a conta dela ao tenant de quem iniciou. No desenho aprovado (Luigi, 2026-12-05): o start devolve o `stateBinding`, o cookie se chama `ip_oauth_binding` e tem `Path` no callback de cada fornecedor (Jira e GitHub iniciados em abas diferentes não se sobrescrevem; duas abas do mesmo fornecedor → vale a última), e o `state` é consumido antes de conferir o cookie.
- Na segunda revisão (2026-12-05, decidido pelo Luigi): conectar o GitHub numa instalação diferente da já conectada no tenant troca a integração para a nova e, depois do commit, desinstala a anterior pela API do GitHub em melhor esforço (falha só é logada), como no desconectar.
- Na segunda revisão (2026-12-05, decidido pelo Luigi): na escolha do site do Jira, "site já conectado" é o de uma integração `connected` ou `error`; uma integração `disconnected` conta como nenhum site conectado (com mais de um site → `resultado=varios_sites`). Complementada na terceira revisão (site conectado fora da lista → `outro_site`).
- No teste manual da segunda revisão (2026-12-05, decidido pelo Luigi): o callback com fornecedor não reconhecido no caminho (ex. `/GitHub/`) redireciona com `resultado=erro` **sem** `fornecedor`, e o console mostra "Não foi possível conectar a integração. Tente de novo." (antes caía em "Jira"). Todo `state` recusado no callback é logado com o motivo — malformado, desconhecido (inclui expirado ou já usado), de outro fornecedor (com o fornecedor do `state`) — e callback sem `state` ou com fornecedor inválido também; o log nunca traz o `state` nem o `code`. Achado: a Callback URL do GitHub App apontava para outro caminho e a volta caía no callback do Jira sem nenhum log.
- Na segunda revisão (2026-12-05, decidido pelo Luigi): a 002 não refaz o registro do webhook do Jira que falhou ao conectar ou numa sincronização (o job diário só renova webhooks existentes). A reconciliação fica com a feature 003, que passa a mudar o conjunto de projetos mapeados.
- Na terceira revisão (2026-12-05, decidido pelo Luigi; achado A, opção a): a reconexão do Jira **não troca de site**. Se o tenant já tem um site conectado (integração `connected` ou `error`) e a conta não autorizou esse site, com qualquer número de sites autorizados, o callback não grava nada e volta com `resultado=outro_site`. O console mostra "Esta conta do Jira não tem acesso ao site já conectado ({site}). Para trocar de site, desconecte o Jira e conecte de novo.", com o site tirado da integração Jira que a tela já carrega. `varios_sites` fica só para quando nenhum site está conectado. Motivo: trocar de site na mesma linha deixava os webhooks do site antigo entregando com JWT válido (o `sync` tentava apagá-los com a credencial do site novo) e os ids de status do site antigo no mapeamento.
- Na terceira revisão (2026-12-05, decidido pelo Luigi; sobra do achado A): trocar de site **desconectando e conectando de novo** continua permitido (mesma linha, mesmo `integrationId`). Se o site autorizado difere do último gravado na linha desconectada (`external_account_id`, que o desconectar mantém), o callback, na mesma transação da conexão, limpa `external_status`/`external_status_name` de todos os mapeamentos do tenant (padrão e projetos) e mantém as labels; estado do padrão que ficaria sem label volta para a label do seed (`ip:<estado>`), e sobreposição de projeto que ficaria sem label é apagada (o estado herda do padrão). Grava `status_mapping.updated` (ator: quem conectou) por escopo alterado, com `reason: "site_changed"`. A volta é `resultado=site_trocado` e o console mostra "Jira conectado no site {site}. Os status do mapeamento eram do site anterior e foram limpos; escolha os status de novo em Mapeamento de status."; com escopos faltando, vale `escopos` (a limpeza acontece do mesmo jeito). Reconectar no mesmo site não limpa nada.
- Na terceira revisão (2026-12-05, decidido pelo Luigi; sobra do achado A): webhooks do site anterior que o desconectar não conseguiu apagar continuam entregando na rota da integração com JWT válido. Na 002, `JiraWebhookHandler.verify` passa a exigir `iss` = client id do app e `context.cloudId` (claims anotadas no Registro da T27) e devolve o `cloudId` na verificação; JWT sem eles é recusado. A 009 ignora (200, sem gravar) a entrega cujo `cloudId` difere do `external_account_id` da integração da rota (requisito registrado na spec da 009 e no contrato de `POST /webhooks/jira/{integrationId}`).
- Na implementação da terceira revisão (2026-12-05, decidido pelo Luigi na T55): o cenário "Reconexão do Jira com uma conta sem acesso ao site conectado" parte do Jira **com erro** e usa o botão "Reconectar", porque o card do Jira conectado só tem "Testar conexão" e "Desconectar" (é o caminho real da tela para reconectar). O `outro_site` com a integração `connected` continua coberto nos testes da API.

- 2026-12-10 (achado no roteiro manual da 009; decidido pelo Luigi, ADR-0012): o Jira aceita **uma URL de webhook por conta e app** ("Only a single URL per user is allowed to be registered via REST API"). Com a URL por integração do ADR-0008, a mesma conta do Jira no mesmo site em dois tenants (ou o webhook que sobrou de uma integração antiga) fazia o segundo registro ser recusado, e a integração ficava conectada sem webhook. O webhook passa a ser registrado sempre em `<WEBHOOK_BASE_URL>/webhooks/jira`, e a rota acha o tenant pelo site e pelo webhook que casou (feature 009). A recusa por URL diferente, que ainda pode acontecer com um webhook antigo, tem o código `webhook_url_conflict`, e a saúde avisa quando o Jira está conectado sem webhook ("Avisos do Jira", spec 008).

- 2026-12-10 (achado no roteiro manual da 009; decidido pelo Luigi): no Jira, projetos gerenciados pela equipe têm status próprios, e a lista de status do site pode trazer dois com o mesmo nome (no site de teste, dois "Concluído" de projetos diferentes). No mapeamento padrão da empresa os dois apareciam iguais, e escolher o do outro projeto fazia a sincronização falhar por falta de transição. `GET /integrations/issue-tracker/statuses` passa a devolver `projectKey` e `projectName` no status que pertence a um só projeto, e a tela mostra "{status} (projeto {chave})". O nome gravado no mapeamento continua sendo só o do status.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
