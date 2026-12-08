# Plano técnico — Feature 006

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-07, com as respostas Q1 a Q8 do mesmo dia). Plano aprovado por Luigi em 2026-12-07.

## Resumo da abordagem

A feature cria três tabelas (`knowledge_documents`, `knowledge_document_versions`, `knowledge_chunks`) e implementa os seis endpoints de conhecimento que o contrato já lista. O envio valida o arquivo, grava-o no storage S3 e cria o documento e a versão `pending` numa transação; depois do commit a API enfileira a ingestão. O worker extrai o texto (PDF ou Markdown), divide em trechos, troca segredos por um marcador, gera os embeddings na Voyage e grava os trechos; a versão fica `indexed` ou `failed`. A busca roda na API: gera o embedding da consulta, filtra por tenant (RLS), escopo e versão indexada mais recente, e devolve os trechos com a citação. Depois da indexação, um segundo job pede regras candidatas à Claude API e as grava como `suggested`. A tela **Base de conhecimento** lista os documentos com status, versões e escopo, e se atualiza sozinha enquanto houver ingestão em andamento.

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml`

1. `KnowledgeDocument` (schema), escrito com propriedades explícitas:
   - campos novos: `scopeName` (texto ou nulo, como em `Rule`), `indexedVersion` (inteiro ou nulo: versão que a busca usa), `archivedAt` (data ou nulo), `createdAt`, `updatedAt`;
   - `versions` vira lista de `KnowledgeDocumentVersion` (schema novo), da mais nova para a mais antiga.
2. `KnowledgeDocumentVersion` (schema novo): `id`, `version`, `fileName`, `mimeType`, `sizeBytes`, `ingestionStatus`, `ingestionError` (texto ou nulo), `uploadedBy`, `uploadedByName` (texto ou nulo), `createdAt`. Todos obrigatórios.
3. `KnowledgeUploadInput`: a descrição diz que `scopeId` é obrigatório nos escopos `project` e `repository` e nulo no `tenant`; que o título é aparado; que o formato é decidido pela extensão e pelo conteúdo (`.pdf` com assinatura `%PDF-`; `.md` ou `.markdown` em UTF-8); que o limite é 20 MB.
4. `GET /knowledge/documents`:
   - a descrição diz quem lê (Q3) e que a lista só traz o que o usuário pode ler, sem os arquivados;
   - parâmetros novos: `scopeType`, `projectId` (documentos do projeto e dos repositórios dele) e `docType`;
   - `ingestionStatus` filtra pela versão mais nova;
   - resposta nova `400`.
5. `POST /knowledge/documents`:
   - a descrição traz a permissão por escopo (Q3), os textos de `413` e `415` da spec e diz que o título padrão é o nome do arquivo;
   - resposta nova `404` (projeto ou repositório do corpo inexistente ou sem acesso).
6. `GET /knowledge/documents/{documentId}`: a descrição diz que a leitura segue a visibilidade do item 4 (sem acesso → 404) e que documento arquivado continua consultável.
7. `DELETE /knowledge/documents/{documentId}`: a descrição diz que arquivar tira o documento da busca, recusa as regras sugeridas pendentes dele e que repetir devolve 204; a permissão segue o escopo gravado.
8. `POST /knowledge/documents/{documentId}/versions`:
   - a descrição diz que a versão anterior continua na busca até a nova ficar `indexed` (Q5) e que o formato pode mudar (Q8);
   - resposta nova `409` (documento arquivado).
9. `POST /knowledge/search`:
   - a descrição diz: qualquer usuário autenticado; sem `repositoryId`, só documentos de escopo `tenant`; com ele, tenant + projeto do repositório + repositório; só a versão indexada mais recente de documentos não arquivados; ordenado por `score` (similaridade de cosseno) decrescente;
   - respostas novas: `404` (repositório inexistente ou sem acesso) e `503` (serviço de embeddings indisponível; a busca pode ser repetida).
10. `KnowledgeSearchHit`: campo novo `documentVersionId`. `SourceCitation`: a descrição diz que, em `kind = document`, `id` é o id do documento e `version` o número da versão.
11. `Rule`: campo novo `sourceDocument` (objeto ou nulo, com `documentId`, `title` e `version`), preenchido quando há `sourceDocumentVersionId`.
12. `DELETE /repositories/{repositoryId}`: a descrição passa a dizer que o desvínculo também arquiva os documentos de escopo `repository`.
13. Resposta `ServiceUnavailable` (componente novo, se ainda não existir) para o `503`.

### `contracts/modelo-de-dados.md`

1. `knowledge_documents`:
   - coluna nova `indexed_version` (int, nulo): versão `indexed` mais recente; é a que a busca usa (Q5);
   - `scope_id` sem FK, com o mesmo `CHECK` de `rules` (nulo se, e só se, `scope_type = 'tenant'`);
   - `current_version` é a última versão enviada e sobe no próprio `UPDATE`;
   - "Quem pode ler/escrever" (Q3) e "Exclusão": documento é arquivado (`archived_at`), nunca apagado; o desvínculo do repositório arquiva os documentos dele; documento de projeto arquivado continua valendo.
2. `knowledge_document_versions`:
   - colunas novas: `file_name` (text, nome original do arquivo) e `rules_suggested_at` (timestamptz, nulo: quando o job de sugestão terminou para a versão, com ou sem regras);
   - único `(tenant_id, document_id, version)`; FKs compostas `(tenant_id, document_id)` → `knowledge_documents` e `(tenant_id, uploaded_by)` → `users`;
   - `mime_type` pode mudar entre versões (Q8).
3. `knowledge_chunks`:
   - FK composta `(tenant_id, document_version_id)` → `knowledge_document_versions`; único `(tenant_id, document_version_id, ordinal)`;
   - coluna nova `heading` (text, nulo): título da seção de onde o trecho veio;
   - `content` é gravado já sem segredos (o marcador de `redactSecrets` no lugar);
   - ao indexar uma versão, os trechos das versões anteriores do documento são apagados na mesma transação (o arquivo continua no storage e a versão no histórico).
4. Regra da busca: troca "versões `indexed` e atuais" por "a versão `indexed` mais recente (`indexed_version`) de documentos não arquivados". A mesma troca em "Regras de integridade entre entidades".
5. `rules.source_document_version_id`: ganha a FK composta `(tenant_id, source_document_version_id)` → `knowledge_document_versions`.
6. `DomainEvent` (exemplos de `event_type`): `knowledge.document_uploaded` (versão 1 e novas versões), `knowledge.document_indexed`, `knowledge.document_ingestion_failed`, `knowledge.document_archived`. `rule.version_created` de regra sugerida tem ator `system`.
7. `Repository` ("Exclusão"): o desvínculo arquiva os documentos de escopo `repository`.
8. Enums: `knowledge_doc_type` e `ingestion_status` nascem no banco nesta feature.

### `packages/contracts` (Zod espelhando o OpenAPI)

- `src/knowledge.ts`, novo: `KNOWLEDGE_DOC_TYPES`, `INGESTION_STATUSES` e os rótulos (`INGESTION_STATUS_LABELS`: Na fila, Indexando, Indexado, Falhou; `KNOWLEDGE_DOC_TYPE_LABELS`); `KNOWLEDGE_MAX_FILE_BYTES`; `knowledgeUploadFieldsSchema` (campos de texto do multipart), `knowledgeDocumentSchema`, `knowledgeDocumentVersionSchema`, `knowledgeDocumentListSchema`, `listKnowledgeDocumentsQuerySchema`, `knowledgeSearchInputSchema`, `knowledgeSearchHitSchema`, `sourceCitationSchema`; `KNOWLEDGE_MESSAGES` (textos da tabela da spec).
- `src/rules.ts`: `sourceDocument` em `ruleSchema`.
- `tests/knowledge-parity.test.ts`, novo; `tests/rules-parity.test.ts` com o campo novo.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato | Itens acima | `contracts/openapi.yaml`, `contracts/modelo-de-dados.md`, `packages/contracts/src/knowledge.ts`, `src/rules.ts`, `src/index.ts`, `tests/knowledge-parity.test.ts`, `tests/rules-parity.test.ts` |
| Domínio | Catálogos (`KNOWLEDGE_DOC_TYPES`, `INGESTION_STATUSES`, `RULE_SUGGESTION_DOC_TYPES`) e rótulos. `nextIngestionStatus(status, outcome)`: o ciclo `pending → processing → indexed \| failed` do glossário, com erro em transição inválida. `documentAppliesToRepository`, `canReadDocumentScope` e `canManageDocumentScope`, reaproveitando as funções de escopo das regras (o tipo `RuleScope` é generalizado para `ResolvedScope`, com `RuleScope` mantido como apelido). Eventos `knowledge.*` e o construtor do payload (ids, tipo, escopo, versão, tamanho e formato; nunca título nem conteúdo). Fila e jobs: `KNOWLEDGE_QUEUE`, `knowledge.ingest`, `knowledge.rules.suggest`, `knowledge.ingestion.sweep`, opções e ids dos jobs | `packages/domain/src/knowledge/document.ts`, `knowledge/scope.ts`, `knowledge/events.ts`, `knowledge/jobs.ts` (novos), `rules/scope.ts`, `events/domain-event.ts`, `index.ts` |
| Banco (migração) | `0009_knowledge`: os dois enums; as três tabelas com `tenant_id`, FKs compostas, `CHECK` do escopo, únicos e índices (HNSW `vector_cosine_ops` em `embedding`; `(tenant_id, scope_type, scope_id)` em chunks e documentos; `(tenant_id, document_id)` em versões); FK de `rules.source_document_version_id` criada como `NOT VALID` (ver Riscos); RLS `ENABLE` + `FORCE` e policy `tenant_isolation` com `nullif(current_setting('app.tenant_id', true), '')::uuid` nas três; grants para `app_user`; função definer para a varredura sem tenant, com a policy `security_definer_lookup`. Parte manual depois de `--> statement-breakpoint`. Down em `migrations/down/0009_knowledge.sql`. A extensão `vector` já é criada pelo `db:bootstrap` | `packages/db/src/schema/knowledge.ts` (novo), `schema/rules.ts`, `schema/index.ts`, `migrations/0009_knowledge.sql`, `migrations/down/0009_knowledge.sql` |
| Banco (repositórios) | `knowledgeRepo`: `insertDocument` (documento + versão 1), `addDocumentVersion` (`current_version + 1` no `UPDATE`), `listDocuments` (filtros, visibilidade, paginação), `findDocument` (com versões e trava opcional), `archiveDocument`, `archiveRepositoryDocuments`, `claimVersionForIngestion` (`pending → processing`), `markVersionIndexed` (grava trechos, `indexed_version`, apaga trechos antigos), `markVersionFailed`, `listVersionChunks`, `markRulesSuggested`, `searchChunks(tx, { embedding, scopes, docTypes, limit })`. `rulesRepo`: `listRuleTitlesFromDocument`, `rejectSuggestedRulesOfDocument`; `RuleView` e as consultas de regra passam a trazer documento, título e versão de origem. `DbClient.listKnowledgeVersionsToSweep` (sem tenant, função definer) | `packages/db/src/repositories/knowledge.ts` (novo), `repositories/rules.ts`, `client.ts`, `index.ts` |
| IA (`packages/ai`) | `Embedder` (interface): `embed(texts, "document" \| "query")` devolve vetores e consumo. `VoyageEmbedder` por `fetch` (sem SDK), com `EMBEDDINGS_MODEL`, `EMBEDDINGS_DIMENSIONS`, lotes e tempo limite; `FakeEmbedder` determinístico (vetor por palavras do texto, para a similaridade funcionar nos testes). `RuleSuggester` (interface): recebe o texto do documento delimitado como dado e devolve até 10 candidatas (título, descrição, categoria, severidade) e o consumo; adapter da Claude API com saída estruturada e prompt versionado; fake com `FAKE_AI_SUGGESTIONS`. `createEmbedder(env)` (`EMBEDDINGS_PROVIDER=fake` só com `NODE_ENV=test`) e `createAiClients` com `ruleSuggester`. Subcaminho `@issue-pilot/ai/embeddings` no `exports`, só com o embedder | `packages/ai/src/embeddings/embedder.ts`, `embeddings/voyage.ts`, `embeddings/fake.ts`, `embeddings/index.ts`, `suggestion/suggester.ts`, `suggestion/prompt.v1.ts`, `anthropic/rule-suggestion.ts`, `fake/suggester.ts` (novos), `factory.ts`, `index.ts`, `package.json` |
| Conhecimento (`packages/knowledge`) | Extração: `extractText(buffer, mimeType)` (PDF por biblioteca; Markdown direto), com `NoTextError`. `chunkDocument(text)`: por título/seção, alvo de ~800 tokens e sobreposição de 100 (estimados por caracteres). `detectFileKind(nome, bytes)` e validação de tamanho. `DocumentStorage` (interface) com `S3DocumentStorage` e `FileSystemDocumentStorage` (fake de teste, numa pasta compartilhada por API e worker); `createDocumentStorage(env)`. `ingestDocumentVersion(deps, job)`: o fluxo de ingestão. `searchKnowledge(deps, input)`: embedding da consulta + `searchChunks` + consumo. `createKnowledgeServices(env)` monta storage e embedder para a API e o worker | `packages/knowledge/src/extraction.ts`, `chunking.ts`, `file-kind.ts`, `storage/storage.ts`, `storage/s3.ts`, `storage/file-system.ts`, `ingestion.ts`, `search.ts`, `factory.ts`, `index.ts`, `package.json`, `vitest.config.mts` |
| Regras (`packages/rules`) | `suggestRulesFromDocument(deps, { tenantId, documentVersionId })`: relê a versão (sai se não está `indexed`, se o documento foi arquivado, se o tipo não está na lista ou se já rodou), monta o texto a partir dos trechos, chama o `RuleSuggester`, pula títulos repetidos, grava as sugeridas com `insertSuggestedRule` e o evento `rule.version_created`, o consumo e `rules_suggested_at` | `packages/rules/src/suggestion.ts` (novo), `index.ts` |
| Integrations | Nada | — |
| API | Módulo `knowledge`: `KnowledgeController` (seis rotas; `FileInterceptor` em memória com limite de 20 MB; `@RequirePermission("knowledge.upload", { anyScope: true })` nos dois envios e no arquivamento) e `KnowledgeService` (visibilidade na leitura; escopo exato na escrita: 404 em projeto ou repositório sem acesso, 403 sem a permissão ali; evento na mesma transação; arquivar recusa as sugeridas pendentes). `KnowledgeIngestionQueue` no `infra`, chamada depois do commit, no molde da `RuleConsistencyQueue` (as duas passam a usar uma base comum). `ErrorFilter` mapeia o erro de tamanho do multer para o 413 da spec. `RepositoriesService.unlink` chama `archiveRepositoryDocuments` e grava um `knowledge.document_archived` por documento. `rules/mappers.ts` devolve `sourceDocument`. Configuração de storage e embeddings | `apps/api/src/modules/knowledge/knowledge.controller.ts`, `knowledge.service.ts`, `mappers.ts`, `knowledge.module.ts`, `apps/api/src/infra/queues.ts`, `infra.module.ts`, `tokens.ts`, `config.ts`, `common/errors/error.filter.ts`, `modules/projects/repositories.service.ts`, `modules/rules/mappers.ts`, `apps/api/tests/helpers.ts`, `package.json` |
| Worker | Fila `knowledge`: `knowledge.ingest` (3 tentativas com espera crescente; id por versão), `knowledge.rules.suggest` (enfileirado pelo worker depois do commit da indexação) e o agendado `knowledge.ingestion.sweep` (a cada 10 minutos: reenfileira versões `pending` há mais de 5 minutos, `processing` há mais de 15 e versões indexadas dos tipos elegíveis sem `rules_suggested_at`). `WorkerDeps` ganha storage, embedder e `ruleSuggester` | `apps/worker/src/knowledge/ingestion.ts`, `knowledge/suggestion.ts` (novos), `queues.ts`, `main.ts`, `package.json` |
| Web | Rota `/base-de-conhecimento`: `page.tsx` (servidor), `knowledge-screen.tsx` (cliente), `actions.ts` (arquivar), `knowledge-options.ts` (sem `"use client"`) e um Route Handler que repassa o multipart à API sem carregar o arquivo inteiro (`upload/route.ts`). Área de arrastar e soltar com validação de formato e tamanho antes do envio; diálogo de envio (título, tipo, escopo com seletor de projeto e de repositório); lista com status, escopo e versão; histórico de versões; "Enviar nova versão" e "Arquivar"; atualização automática enquanto houver "Na fila" ou "Indexando". Sem `knowledge.upload` no escopo, só leitura. Menu **Base de conhecimento** com `anyScope`. Tela Regras: a origem da sugerida passa a citar documento e versão. O mockup vem antes da tela | `apps/web/app/(console)/base-de-conhecimento/*`, `apps/web/app/(console)/regras/rules-screen.tsx`, `regras/rule-options.ts`, `apps/web/lib/menu.ts`, `components/app-shell/*` (ícone), `apps/web/tests/menu.test.ts`, `design/telas/base-de-conhecimento.html`, `design/telas/regras.html`, `design/README.md` |
| Testes e2e | API e worker do Playwright sobem com `EMBEDDINGS_PROVIDER=fake`, `STORAGE_PROVIDER=fake` e a mesma pasta de storage; arquivos de exemplo versionados | `playwright.config.ts`, `tests/support/world.ts`, `tests/fixtures/knowledge/` (`politica-lgpd.pdf`, `sem-texto.pdf`, `guia-api.md`, `guia-api-v2.md`, `planilha.xlsx`) |
| Infra / configuração | Variáveis novas: `STORAGE_PROVIDER` (`s3` ou `fake`) e `STORAGE_FAKE_DIR` (só teste). `EMBEDDINGS_PROVIDER` ganha o valor `fake`. `S3_*`, `EMBEDDINGS_*` e `VOYAGE_API_KEY` já existem e passam a ser lidas pela API e pelo worker. No compose, a API continua sem `ANTHROPIC_API_KEY` | `.env.example`, `docker-compose.yml`, `packages/config/eslint.config.js`, `packages/config/tests/boundaries.test.ts`, `AGENTS.md` (armadilhas, no fechamento), `specs/adr/0009-embeddings-na-api.md` |

### Fronteiras de import

- `packages/domain` segue sem fornecedor e sem I/O.
- O Drizzle aparece só em `packages/db`. `packages/knowledge` e `packages/rules` usam os repositórios e `withTenant`.
- `packages/ai` não importa `packages/db`: devolve o consumo, e quem grava `ai_usage_records` é `packages/knowledge` (embeddings) e `packages/rules` (sugestão).
- A API continua sem importar `@issue-pilot/ai` nem `@issue-pilot/rules`. Ela importa `@issue-pilot/knowledge`, que usa só `@issue-pilot/ai/embeddings`. A regra de lint passa a dizer isso: em `packages/knowledge`, só o subcaminho `embeddings` de `@issue-pilot/ai` é permitido; assim a Claude API não chega à API por esse caminho.
- Regras de lint novas: `@aws-sdk/client-s3` e a biblioteca de PDF só em `packages/knowledge`.
- `apps/web` não importa `@issue-pilot/knowledge`; os catálogos e textos vêm de `@issue-pilot/contracts`, com paridade conferida em `catalog-parity.test.ts`.

### Fluxo do envio e da ingestão

1. `POST /knowledge/documents` (ou `/versions`): valida permissão e escopo, formato (415) e tamanho (413), calcula o SHA-256 e grava o arquivo em `tenants/{tenantId}/knowledge/{documentId}/{version}`.
2. Numa transação: documento e versão `pending` (ou `current_version + 1`) e o evento `knowledge.document_uploaded`. Se a transação falhar, o arquivo gravado fica órfão no storage (sem efeito na aplicação).
3. Depois do commit, a API enfileira `knowledge.ingest` com `{ tenantId, documentId, versionId }`. Falha ao enfileirar só loga; a varredura cobre.
4. O worker passa a versão para `processing`, baixa o arquivo, extrai o texto e divide em trechos. Cada trecho passa por `redactSecrets` antes do embedding e é gravado já sem o segredo.
5. Os embeddings são pedidos em lotes. O consumo de cada lote respondido vai para `ai_usage_records` (`operation = embedding`) numa transação própria, antes dos trechos.
6. Numa transação: trechos gravados, versão `indexed`, `indexed_version` atualizado (só se a versão for maior que a já indexada), trechos das versões anteriores apagados e evento `knowledge.document_indexed`.
7. Falha definitiva (PDF sem texto, arquivo ilegível): versão `failed` com o texto da spec e evento `knowledge.document_ingestion_failed`, sem nova tentativa. Falha passageira (Voyage ou storage fora): o job tenta de novo; esgotadas as tentativas, a versão fica `failed` com um texto genérico.
8. Depois do commit da indexação, se o tipo do documento for `compliance`, `business_rules`, `architecture` ou `code_guide`, o worker enfileira `knowledge.rules.suggest`.

### Fluxo da sugestão de regras

1. O job relê a versão e sai sem chamar a IA se ela não está `indexed`, se o documento foi arquivado ou se `rules_suggested_at` já está preenchido.
2. O texto dos trechos (já sem segredos) vai à Claude API delimitado como dado, até um teto de tamanho.
3. Das candidatas, saem as que repetem o título de uma regra já vinda do mesmo documento (comparação sem diferenciar maiúsculas, acentos e espaços), em qualquer status. Ficam no máximo 10.
4. Numa transação: cada sugerida entra com `insertSuggestedRule` (escopo do documento; em escopo `repository`, com a linha do repositório travada em `share`), evento `rule.version_created` com ator `system`, e `rules_suggested_at`.
5. O consumo vai para `ai_usage_records` (`operation = rule_suggestion`) numa transação própria, também quando a resposta é descartada. Resposta descartada preenche `rules_suggested_at` sem regras: o documento continua "Indexado" (Q6).
6. Regra sugerida não dispara a checagem de consistência; ela roda na aprovação (005).

### Fluxo da busca

1. `POST /knowledge/search` valida a entrada. Com `repositoryId`, confere que o usuário enxerga o projeto do repositório (senão 404).
2. A consulta passa por `redactSecrets` e vira embedding (`input_type` de consulta). O consumo é gravado na transação da busca.
3. `searchChunks` filtra por RLS, escopo aplicável, tipo de documento, documento não arquivado e `indexed_version`, ordena pela distância de cosseno e devolve `limit` trechos.
4. Cada resultado traz o conteúdo, o `score` e a citação com título e versão.

## Pendências herdadas e como são atendidas

| Origem | Pendência | Como |
|---|---|---|
| 001 (`RF-001`, "RLS em todas as tabelas de negócio") | Toda tabela nova entra no cenário e no teste de isolamento | As três tabelas entram nos exemplos de `RF-001` e em `BUSINESS_TABLES` de `packages/db/tests/isolation.test.ts` |
| 005 (Q2 e T39) | `rules.source_document_version_id` sem FK | FK composta na `0009_knowledge` |
| 005 (Q2 e T39) | Nome e versão do documento em `Rule` e na aba Sugeridas pela IA | `Rule.sourceDocument`; a tela troca "Sugerida a partir de um documento da Base de conhecimento." pela linha com título e versão (texto no mockup, com selo "proposto") |
| 005 (testes) | Testes inserem sugeridas com um id de versão inexistente | Um helper cria documento e versão reais; `rules.test.ts`, `rules-repo.test.ts`, `repositories.test.ts`, `regras.steps.ts` e `regras.spec.ts` passam a usá-lo |
| 005 (aceite "Aprovar regra sugerida") | O nome "politica-lgpd.pdf" só apareceria na tela com a 006 | O cenário passa a conferir o nome e a versão na tela |
| 005 (desvínculo de repositório) | Regras do repositório são arquivadas; documentos não tinham destino | Q4: arquivados na mesma transação, com evento |
| 005 (`packages/ai`) | Fábrica, `redactSecrets` e registro de consumo prontos | Reaproveitados; a fábrica ganha o embedder e o `RuleSuggester` |
| ADR-0007 e constituição §5 | Consumo gravado; varredura de segredos; conteúdo do tenant como dado; busca filtrada por tenant e escopo | Fluxos acima; nenhum conteúdo de documento é logado |
| `design/README.md` | "Base de conhecimento" está "a fazer" | Mockup criado e aprovado na fase de frontend (Q1); a tabela do README é atualizada |
| 007 e 011 (specs, ainda não aprovadas) | Ferramenta MCP `search_knowledge` | `POST /knowledge/search` pronto, com leitura para Developer; a ferramenta em si é da 007 |
| 008 (spec, ainda não aprovada) | Checagem "regras e conhecimento" na saúde | `listDocuments` e os status ficam disponíveis; nenhuma checagem de saúde é implementada aqui |
| 012 (spec, ainda não aprovada) | Validação de conflito com trechos da base | `searchKnowledge` é reaproveitável pelo worker; nada da 012 é implementado aqui |

## Estratégia de testes

Cada teste é escrito antes da implementação e precisa falhar pelo motivo esperado. Nenhum teste chama Voyage, Claude API ou S3 reais.

- **Aceite, RF-010 (`tests/acceptance/RF-010-base-de-conhecimento.feature` + `steps/conhecimento.steps.ts`), um cenário por cenário da spec:**

  | Cenário | Como |
  |---|---|
  | Upload e indexação de PDF | UI, como PO, com o worker no ar: envia `politica-lgpd.pdf`, vê "Na fila" ou "Indexando" e espera "Indexado" sem recarregar; o evento `knowledge.document_indexed` é lido do banco pelo fixture |
  | Busca cita a fonte | API: documento indexado; `POST /knowledge/search` com "posso logar CPF?" e o repositório `acme/payments`; confere a citação "politica-lgpd.pdf", versão 1 |
  | Isolamento na busca | API: documento indexado em Globex; a busca de um usuário de Acme não traz trecho dele |
  | Escopo de projeto | API: documento no projeto "Checkout"; busca para um repositório de "Pagamentos" não o traz, e para `acme/checkout` traz |
  | Nova versão substitui na busca | UI envia a versão 2 de `guia-api.md`; depois de "Indexado", a busca (API) só traz trechos da versão 2 e o histórico da tela lista as duas |
  | Formato não suportado | UI: `planilha.xlsx` mostra o texto da spec; a API responde 415 com o mesmo texto |
  | Arquivo grande demais | UI: arquivo acima de 20 MB gerado no teste mostra o texto da spec; a API responde 413 |
  | PDF sem texto | UI com o worker no ar: `sem-texto.pdf` termina em "Falhou" com o texto da spec |
  | Regras sugeridas a partir do documento | UI com o worker e o `RuleSuggester` fake: depois de indexado, a aba "Sugeridas pela IA" de Regras mostra "Nunca registrar dados pessoais em logs" citando documento e versão |
  | Developer não envia documentos | API: `POST /knowledge/documents` → 403 `FORBIDDEN` |

- **Aceite herdado:** os exemplos de `RF-001` ganham as três tabelas; `RF-009` "Aprovar regra sugerida" confere o nome do documento.
- **e2e (`tests/e2e/base-de-conhecimento.spec.ts`):** axe sem violações sérias na tela e nos diálogos, em tema claro e escuro; menu por papel (Tech Lead, PO, PO restrito a um projeto, Developer); só leitura para quem abre o endereço sem a permissão; arrastar e soltar; arquivar tira da lista; desvincular o repositório arquiva o documento dele; a origem da sugerida na tela Regras.
- **API (Vitest + Postgres real, storage e embedder fake, fila fake; `apps/api/tests/knowledge.test.ts`):**
  - envio: 202 com versão 1 `pending`, arquivo no storage com a chave do modelo de dados, evento, job enfileirado; título padrão do nome do arquivo; validações (título, escopo sem `scopeId`); 415 por extensão e por conteúdo (`.pdf` sem `%PDF-`); 413; `scopeId` de outro tenant ou sem acesso → 404;
  - nova versão: `current_version` sobe, formato pode mudar, documento arquivado → 409, dois envios simultâneos geram versões diferentes;
  - leitura: filtros, paginação, visibilidade por papel e por projeto, 404 de outro tenant;
  - arquivar: 204, some da lista e da busca, repetir devolve 204, sugeridas pendentes recusadas com evento;
  - permissões: 403 para Developer e Auditor antes da validação do corpo; PO restrito envia no próprio projeto, 403 em documento de tenant, 404 em outro projeto;
  - busca: escopos (sem repositório, com repositório), `docTypes`, `limit`, versão indexada mais recente, documento arquivado fora, repositório sem acesso → 404, embedder fora → 503, consumo gravado;
  - `repositories.test.ts`: desvincular arquiva os documentos do repositório e grava os eventos;
  - `rules.test.ts`: `sourceDocument` preenchido.
- **`packages/knowledge` (Vitest; Postgres real onde há banco):** extração de PDF com texto, PDF sem texto (`NoTextError`) e Markdown; chunking (respeita títulos, tamanho alvo, sobreposição, documento curto vira um trecho, texto sem títulos); `detectFileKind`; storage S3 com cliente simulado (chave, tipo de conteúdo) e storage em arquivo; `ingestDocumentVersion` (indexa e grava consumo; idempotente em nova entrega; falha definitiva e passageira; apaga trechos da versão anterior; versão mais antiga que termina depois não rebaixa `indexed_version`; segredo no texto vira marcador); `searchKnowledge`.
- **`packages/rules`:** `suggestRulesFromDocument` grava sugeridas com origem, escopo e evento; pula títulos repetidos; respeita o teto de 10; não roda duas vezes; tipo fora da lista não chama a IA; resposta descartada grava o consumo e encerra; repositório desvinculado no meio não deixa regra órfã.
- **Worker (`apps/worker/tests/knowledge-ingestion.test.ts`):** o processador encaminha os três jobs; a indexação enfileira a sugestão só para os tipos elegíveis; a varredura reenfileira só o que está parado.
- **`packages/ai` (unitários, sem rede):** `VoyageEmbedder` com `fetch` simulado (corpo do pedido, lotes, consumo, erro e tempo limite); `FakeEmbedder` (determinístico; textos parecidos ficam mais próximos); o prompt de sugestão põe o documento só no bloco de dados; o adapter confere o `stop_reason`, valida a saída e leva o consumo no erro; `createEmbedder` e `createAiClients` recusam os fakes fora de teste.
- **Banco (`packages/db/tests/knowledge.test.ts`, `knowledge-repo.test.ts`):** isolamento RLS das três tabelas; `CHECK` do escopo; únicos; FKs compostas (inclusive a de `rules`); incremento de versão sob concorrência; `searchChunks` por escopo, tipo, versão indexada e arquivamento; migração e down num banco limpo.
- **Contrato:** `knowledge-parity.test.ts`; `pnpm contract:check` verde; `catalog-parity.test.ts` com os catálogos novos.
- **Unitários de domínio:** `nextIngestionStatus` (todas as transições, válidas e inválidas), `documentAppliesToRepository`, `canReadDocumentScope`, `canManageDocumentScope`, ids dos jobs.
- **Web:** `menu.test.ts` com o item novo; teste da validação de arquivo no cliente (formato e tamanho).
- **Lint:** `boundaries.test.ts` com as regras novas.

## Riscos e decisões

- **Dependências novas:**
  - `@aws-sdk/client-s3` em `packages/knowledge`: storage da constituição (S3; MinIO no local).
  - Uma biblioteca de extração de texto de PDF em `packages/knowledge`. Proponho `unpdf` (pdf.js empacotado para Node, sem binário nativo); confirmo a versão e a licença na tarefa da extração e, se não servir, uso `pdfjs-dist` direto.
  - `@types/multer` (dev) em `apps/api`: o `FileInterceptor` já vem com `@nestjs/platform-express`.
  - Sem SDK da Voyage: a chamada é um `POST` por `fetch`. Confiro o formato atual da API da Voyage na documentação antes de escrever o adapter.
- **ADR-0009 (proponho abrir, na Fase A):** "Embeddings da consulta na API". Registra a exceção à regra "IA do servidor só no worker": a API gera embeddings para a busca síncrona e guarda `VOYAGE_API_KEY`; a Claude API continua só no worker.
- **FK de `rules.source_document_version_id` como `NOT VALID`:** os bancos locais têm regras sugeridas de teste da 005 com ids que não existem. A FK vale para toda linha nova e não confere as antigas. Não há produção ainda. Alternativa, se você preferir: a migração zera a coluna nas linhas órfãs e cria a FK normal.
- **Storage nos testes:** o CI só tem Postgres e Redis. O fake grava numa pasta temporária, compartilhada entre a API e o worker do e2e. O adapter S3 é testado com cliente simulado e conferido à mão contra o MinIO do compose no roteiro manual.
- **HNSW com filtro:** o índice aproxima os vizinhos antes de aplicar escopo e tipo, e pode devolver menos de `limit` trechos num tenant pequeno dentro de um banco grande. Uso a varredura iterativa do pgvector se a versão da imagem tiver; senão, aumento `hnsw.ef_search` na transação da busca. Confirmo a versão na tarefa do repositório.
- **Tamanho do trecho:** "~800 tokens" é estimado por caracteres (4 por token), sem tokenizador. O alvo fica em cerca de 3.200 caracteres, com sobreposição de 400.
- **Seções em PDF:** PDF não traz títulos de forma confiável. Markdown é dividido pelos títulos; PDF, por página e parágrafo.
- **Envio pelo console:** server action do Next tem limite de corpo baixo. O envio passa por um Route Handler que repassa o fluxo à API. Confirmo o comportamento do Next 16 na primeira tarefa da tela.
- **Arquivo em memória na API:** até 20 MB por requisição ficam em memória durante o envio. Aceitável no volume previsto; se pesar, o envio passa a ir em fluxo direto ao storage.
- **Custo:** embeddings por documento e por busca, e uma chamada à Claude API por versão indexada dos quatro tipos. O texto enviado para sugestão tem teto (cerca de 60 mil tokens, do início do documento). Não há limite por tenant nesta feature.
- **Voyage fora:** a ingestão tenta de novo e a busca responde 503. Enviar documento nunca depende da IA.
- **Job perdido:** a varredura a cada 10 minutos cobre falha de enfileiramento e worker que caiu no meio.
- **Conteúdo dos documentos:** vai aos provedores delimitado como dado, depois de `redactSecrets`. Eventos e logs levam ids, tipo, escopo, versão, tamanho e formato; nunca título, nome de arquivo nem texto.
- **Pontos em que a spec deixa margem (valem com a aprovação deste plano; os textos são confirmados na aprovação do mockup):**
  - campos novos do contrato (itens 1, 2, 10 e 11 do OpenAPI) e os eventos `knowledge.document_uploaded`, `knowledge.document_ingestion_failed` e `knowledge.document_archived`;
  - colunas `indexed_version`, `file_name`, `rules_suggested_at` e `heading`;
  - trechos de versões anteriores são apagados quando a nova é indexada; o arquivo e a linha da versão ficam;
  - o segredo encontrado é gravado no trecho como marcador (o arquivo original no storage não muda);
  - a lista não mostra documentos arquivados e não há "desarquivar";
  - enviar nova versão de documento arquivado → 409;
  - arquivo idêntico ao da versão atual (mesmo SHA-256) é aceito como versão nova;
  - `.md` e `.markdown` são aceitos; o tipo informado pelo navegador é ignorado;
  - o menu aparece para quem tem `knowledge.upload` em algum escopo; os demais abrem a tela pelo endereço, só para leitura (como em Regras);
  - falha passageira esgotada: "Não foi possível indexar o documento. Envie o arquivo de novo.";
  - textos fora da spec entram no mockup com selo "proposto": rótulos dos tipos de documento e dos escopos, campos do diálogo de envio, avisos de envio e arquivamento, confirmação do arquivamento, estados vazios, título do histórico, o 409 do documento arquivado e a linha de origem da regra sugerida ("Sugerida a partir de {título} · versão {n}.").

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (domínio sem fornecedor; ORM só em `packages/db`; clientes de IA só em `packages/ai`; extração, chunking e busca em `packages/knowledge`; ingestão no worker). A exceção dos embeddings na API vai para o ADR-0009
- [x] Contrato atualizado antes do código (Fase A)
- [x] Testes de aceite antes da implementação
- [x] Sem segredos no código; `STORAGE_PROVIDER` e `STORAGE_FAKE_DIR` entram no `.env.example`
