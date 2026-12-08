# Tarefas — Feature 006

> Gerado a partir de `plan.md` (aprovado em 2026-12-07). Cada tarefa: pequena (≤ ~1 hora de trabalho do agente), verificável, com o teste vindo antes.
> `[P]` marca tarefas que podem rodar em paralelo. `[manual]` precisa do Luigi e de fornecedores reais (fora do CI). `[aprovação]` para até o Luigi aprovar.
> Pré-requisito: features 001 a 005 na main; `docker compose up -d postgres redis` para os testes; com o compose inteiro no ar, e2e com `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`.

**Preparação do Luigi (só antes da T46):** `VOYAGE_API_KEY` e `ANTHROPIC_API_KEY` no `.env` local, o MinIO do compose no ar e um tenant local (não os de teste) com um projeto e um repositório.

## Fase A — Contratos e testes

- [x] T01 Contrato OpenAPI, itens 1 a 13 do plano:
  - `KnowledgeDocument` com `scopeName`, `indexedVersion`, `archivedAt`, `createdAt`, `updatedAt` e `versions` como lista de `KnowledgeDocumentVersion` (schema novo, propriedades explícitas, sem `allOf`);
  - descrição de `KnowledgeUploadInput` (escopo, título aparado, formato por extensão e conteúdo, 20 MB);
  - `GET /knowledge/documents`: quem lê, sem arquivados, parâmetros `scopeType`, `projectId`, `docType`, resposta 400;
  - `POST /knowledge/documents`: permissão por escopo, textos de 413 e 415, título padrão, resposta 404;
  - `GET` e `DELETE /knowledge/documents/{documentId}`: visibilidade, arquivado consultável, arquivar recusa sugeridas e é idempotente;
  - `POST .../versions`: versão anterior na busca até a nova indexar, formato pode mudar, resposta 409;
  - `POST /knowledge/search`: regras de escopo, ordenação, respostas 404 e 503; `KnowledgeSearchHit.documentVersionId`; descrição de `SourceCitation`;
  - `Rule.sourceDocument`; `DELETE /repositories/{repositoryId}` arquiva documentos; componente `ServiceUnavailable`.

  — **verificação:** `pnpm contract:check` passa
- [x] T02 [P] Modelo de dados, itens 1 a 8 do plano:
  - `knowledge_documents`: `indexed_version`, `scope_id` sem FK e `CHECK`, `current_version`, quem lê e quem escreve, exclusão;
  - `knowledge_document_versions`: `file_name`, `rules_suggested_at`, único, FKs compostas, formato pode mudar;
  - `knowledge_chunks`: FK composta, único por ordinal, `heading`, conteúdo sem segredos, trechos antigos apagados;
  - regra da busca com a versão `indexed` mais recente, também em "Regras de integridade";
  - FK de `rules.source_document_version_id`; eventos `knowledge.*`; `Repository` (exclusão); nota dos dois enums.

  — **verificação:** revisão do diff contra o plano; cada um dos 8 itens tem trecho correspondente
- [x] T03 [P] ADR-0009 "Embeddings da consulta na API" em `specs/adr/0009-embeddings-na-api.md` (contexto, opções da Q2, decisão, consequências), a partir do template. — **verificação:** `./scripts/check-placeholders.sh` sem pendência no arquivo
- [x] T04 `packages/contracts/src/knowledge.ts`: catálogos e rótulos, `KNOWLEDGE_MAX_FILE_BYTES`, os schemas do plano e `KNOWLEDGE_MESSAGES`; `sourceDocument` em `ruleSchema`; exportação em `index.ts`. Teste primeiro, em `packages/contracts/tests/knowledge-parity.test.ts` e `rules-parity.test.ts`:
  - paridade Zod × OpenAPI dos seis endpoints e dos schemas, e de `Rule.sourceDocument`;
  - escopo `project` ou `repository` sem `scopeId` recusado; escopo `tenant` com `scopeId` recusado; título aparado e limites (1 e 201 caracteres);
  - busca: `query` com 2 e com 2001 caracteres recusada; `limit` 0 e 21 recusados; padrão 8;
  - `INGESTION_STATUS_LABELS` e `KNOWLEDGE_MESSAGES` com os textos exatos da tabela da spec.

  — **verificação:** `knowledge-parity.test.ts` falha por schema inexistente e passa depois
- [x] T05 Arquivos de exemplo em `tests/fixtures/knowledge/`: `politica-lgpd.pdf` (PDF com texto sobre dados pessoais, CPF e logs), `sem-texto.pdf` (PDF válido sem texto), `guia-api.md`, `guia-api-v2.md` (conteúdo distinguível da v1) e `planilha.xlsx`. — **verificação:** os PDFs abrem num leitor; tamanho total abaixo de 200 KB
- [x] T06 Aceite, falhando:
  - `tests/acceptance/RF-010-base-de-conhecimento.feature` com os 10 cenários da spec e `steps/conhecimento.steps.ts`, cada step pendente apontando a tarefa que o implementa;
  - `knowledge_documents`, `knowledge_document_versions` e `knowledge_chunks` nos exemplos de "RLS em todas as tabelas de negócio" de `RF-001`;
  - `RF-009` "Aprovar regra sugerida" passa a conferir "politica-lgpd.pdf" e a versão na tela.

  Os steps de tela supõem rótulos que o mockup (T33) confirma. — **verificação:** `pnpm test:e2e` lista os 10 cenários novos, os 3 exemplos e o cenário alterado falhando pelo motivo esperado (rota 404, tabela inexistente, tela ausente); os demais continuam verdes
- [x] T07 [P] Testes do banco, escritos antes da migração:
  - as três tabelas em `BUSINESS_TABLES` de `isolation.test.ts`;
  - `packages/db/tests/knowledge.test.ts`: `CHECK` do escopo; único de versão por documento e de ordinal por versão; documento, usuário e versão de outro tenant recusados pelas FKs compostas; regra nova com `source_document_version_id` inexistente recusada.

  — **verificação:** `pnpm test --filter @issue-pilot/db` falha por tabela inexistente

## Fase B — Backend

- [x] T08 [P] Domínio, documento: catálogos e rótulos, `RULE_SUGGESTION_DOC_TYPES`, `nextIngestionStatus`, eventos `knowledge.*` e o construtor do payload. Teste primeiro, em `packages/domain/tests/knowledge.test.ts`:
  - as transições válidas (`pending → processing`, `processing → indexed`, `processing → failed`) e todas as demais recusadas;
  - payload dos eventos sem título, nome de arquivo nem conteúdo.

  — **verificação:** `knowledge.test.ts` do domínio falha por função inexistente e passa depois
- [x] T09 [P] Domínio, escopo e jobs: `ResolvedScope` (com `RuleScope` como apelido), `documentAppliesToRepository`, `canReadDocumentScope`, `canManageDocumentScope`; `KNOWLEDGE_QUEUE`, nomes, opções e ids dos três jobs. Teste primeiro, em `packages/domain/tests/knowledge-scope.test.ts`:
  - documento de tenant, do projeto do repositório e do próprio repositório valem; de outro projeto e de outro repositório não;
  - leitura: tenant para todos; projeto e repositório só para quem enxerga o projeto;
  - escrita: `knowledge.upload` no tenant inteiro ou no projeto do escopo;
  - id do job por versão, sem ":".

  — **verificação:** o teste falha por função inexistente e passa depois; `rule-scope.test.ts` continua verde
- [x] T10 Migração `0009_knowledge` (`pnpm db:generate` + parte manual depois de `--> statement-breakpoint`) e `down/0009_knowledge.sql`; `packages/db/src/schema/knowledge.ts`; FK `NOT VALID` em `rules`; RLS, policies, grants e a função definer da varredura. — **verificação:** `pnpm db:migrate`, `pnpm db:migrate:down` e `pnpm db:migrate` de novo sem erro; os testes da T07 passam
- [x] T11 `knowledgeRepo`, escrita: `insertDocument`, `addDocumentVersion`, `findDocument`, `archiveDocument`, `archiveRepositoryDocuments`. Teste primeiro, em `packages/db/tests/knowledge-repo.test.ts`:
  - documento nasce com a versão 1 `pending`; dois `addDocumentVersion` simultâneos recebem versões diferentes;
  - arquivar é idempotente; `archiveRepositoryDocuments` só toca os documentos de escopo `repository` daquele repositório e devolve os arquivados.

  — **verificação:** o teste falha por função inexistente e passa depois
- [x] T12 `knowledgeRepo`, ingestão: `claimVersionForIngestion`, `markVersionIndexed`, `markVersionFailed`, `listVersionChunks`, `markRulesSuggested`; `DbClient.listKnowledgeVersionsToSweep`. Teste primeiro, no mesmo arquivo:
  - só versão `pending` (ou `processing` parada) é reivindicada; a segunda reivindicação devolve nulo;
  - indexar grava os trechos, atualiza `indexed_version` e apaga os trechos das versões anteriores;
  - versão mais antiga indexada depois de uma mais nova não rebaixa `indexed_version` nem apaga os trechos da nova;
  - a varredura devolve só versões paradas além dos prazos e indexadas elegíveis sem `rules_suggested_at`, de qualquer tenant.

  — **verificação:** o teste falha por função inexistente e passa depois
- [x] T13 `knowledgeRepo`, leitura e busca: `listDocuments` (filtros, visibilidade, paginação, `scopeName`, nome de quem enviou) e `searchChunks`; confirmar a versão do pgvector e o ajuste do HNSW com filtro. Teste primeiro, no mesmo arquivo:
  - lista: filtros de status, escopo, projeto (com os repositórios dele) e tipo; arquivados fora; visibilidade por projetos;
  - busca: ordena por similaridade; respeita escopos, `docTypes` e `limit`; só a versão indexada mais recente; documento arquivado fora; tenant pequeno entre muitos trechos de outro tenant ainda recebe `limit` resultados.

  — **verificação:** o teste falha por função inexistente e passa depois
- [x] T14 [P] `rulesRepo`: `listRuleTitlesFromDocument`, `rejectSuggestedRulesOfDocument`, e documento, título e versão de origem em `RuleView`. Helper de teste que cria documento e versão reais; os testes da 005 que usam id inventado passam a usá-lo. Teste primeiro, em `packages/db/tests/rules-repo.test.ts`. — **verificação:** os casos novos falham e passam depois; os testes de regras da 005 continuam verdes com a FK
- [x] T15 [P] `packages/ai`, embeddings: interface `Embedder`, `FakeEmbedder`, `VoyageEmbedder` por `fetch` (formato conferido na documentação da Voyage antes), `createEmbedder`, subcaminho `@issue-pilot/ai/embeddings`. Teste primeiro, em `packages/ai/tests/embeddings.test.ts`:
  - Voyage com `fetch` simulado: modelo, dimensões e tipo de entrada no corpo; lotes; consumo somado; erro HTTP e tempo limite viram erro sem o texto enviado;
  - fake: mesmo texto, mesmo vetor; textos com palavras em comum ficam mais próximos que textos sem;
  - `EMBEDDINGS_PROVIDER=fake` fora de `NODE_ENV=test` impede a criação.

  — **verificação:** o teste falha por módulo inexistente e passa depois
- [x] T16 [P] `packages/ai`, sugestão: interface `RuleSuggester`, `suggestion/prompt.v1.ts`, fake com `FAKE_AI_SUGGESTIONS`, adapter da Claude API com saída estruturada, `createAiClients` com `ruleSuggester`. Teste primeiro, em `packages/ai/tests/suggestion.test.ts`:
  - o texto do documento só aparece no bloco de dados, nunca no prompt de sistema;
  - o adapter confere o `stop_reason` antes de ler a saída, valida categoria e severidade, corta em 10 e devolve o consumo;
  - recusa, corte e saída inválida viram `AiOutputError` com o consumo;
  - o fake sugere "Nunca registrar dados pessoais em logs" para texto que fala de dados pessoais.

  — **verificação:** o teste falha por módulo inexistente e passa depois
- [x] T17 [P] `packages/knowledge`, arquivo: `detectFileKind`, validação de tamanho, `extractText` e `NoTextError`; dependência de PDF (versão e licença conferidas; `unpdf` ou `pdfjs-dist`). Teste primeiro, em `packages/knowledge/tests/extraction.test.ts`:
  - `.pdf` com `%PDF-` e `.md`/`.markdown` aceitos; `.xlsx`, `.pdf` sem a assinatura e `.md` binário recusados;
  - `politica-lgpd.pdf` devolve o texto; `sem-texto.pdf` lança `NoTextError`; PDF corrompido lança erro definitivo;
  - Markdown devolve o texto com os títulos.

  — **verificação:** o teste falha por módulo inexistente e passa depois
- [x] T18 [P] `packages/knowledge`, chunking: `chunkDocument`. Teste primeiro, em `packages/knowledge/tests/chunking.test.ts`:
  - Markdown é dividido nos títulos e cada trecho leva o `heading`;
  - seção longa vira vários trechos perto do alvo, com sobreposição; nenhum trecho passa do teto;
  - documento curto vira um trecho; texto sem títulos é dividido por parágrafo; texto vazio não gera trecho.

  — **verificação:** o teste falha por módulo inexistente e passa depois
- [x] T19 [P] `packages/knowledge`, storage: interface `DocumentStorage`, `S3DocumentStorage` (dependência `@aws-sdk/client-s3`), `FileSystemDocumentStorage`, `createDocumentStorage`. Teste primeiro, em `packages/knowledge/tests/storage.test.ts`:
  - S3 com cliente simulado: bucket, chave e tipo de conteúdo no `put`; `get` devolve os bytes;
  - storage em arquivo grava e lê pela mesma chave, e recusa chave que sai da pasta;
  - `STORAGE_PROVIDER=fake` fora de `NODE_ENV=test` impede a criação.

  — **verificação:** o teste falha por módulo inexistente e passa depois
- [x] T20 `packages/knowledge`, ingestão: `ingestDocumentVersion`. Teste primeiro, em `packages/knowledge/tests/ingestion.test.ts` (Postgres real, storage em arquivo, embedder fake):
  - indexa `politica-lgpd.pdf`: trechos gravados, versão `indexed`, evento `knowledge.document_indexed`, consumo `embedding` gravado;
  - segunda entrega do mesmo job não duplica trechos nem evento;
  - `sem-texto.pdf`: versão `failed` com o texto da spec e evento, sem chamar o embedder;
  - embedder fora: o erro sobe (nova tentativa) e a versão não fica `indexed`; na última tentativa fica `failed` com o texto genérico;
  - segredo no texto vira marcador no trecho gravado e no texto enviado ao embedder;
  - consumo dos lotes respondidos é gravado mesmo quando um lote seguinte falha.

  — **verificação:** o teste falha por função inexistente e passa depois
- [x] T21 `packages/knowledge`, busca e fábrica: `searchKnowledge` e `createKnowledgeServices`. Teste primeiro, em `packages/knowledge/tests/search.test.ts`:
  - devolve trechos com `score`, título, versão e ids; consumo `embedding` gravado;
  - a consulta passa por `redactSecrets`; embedder fora vira erro próprio de indisponibilidade.

  — **verificação:** o teste falha por função inexistente e passa depois
- [x] T22 `packages/rules`: `suggestRulesFromDocument`. Teste primeiro, em `packages/rules/tests/suggestion.test.ts` (Postgres real, sugeridor fake):
  - grava as sugeridas com origem, escopo do documento, categoria e severidade, e `rule.version_created` com ator `system`; consumo `rule_suggestion` gravado;
  - pula título que já existe como regra do mesmo documento (ativa, sugerida, recusada ou arquivada), sem diferenciar maiúsculas e acentos;
  - no máximo 10; segunda execução não chama a IA; tipo `glossary` não chama a IA; documento arquivado não chama a IA;
  - resposta descartada grava o consumo, preenche `rules_suggested_at` e não cria regra;
  - documento de repositório já desvinculado não cria regra.

  — **verificação:** o teste falha por função inexistente e passa depois
- [x] T23 Lint: `packages/knowledge` só importa `@issue-pilot/ai/embeddings`; `@aws-sdk/client-s3` e a biblioteca de PDF só em `packages/knowledge`; mensagem de `aiOnlyInWorker` atualizada. Teste primeiro, em `packages/config/tests/boundaries.test.ts`. — **verificação:** os casos novos falham e passam depois; `pnpm lint` verde
- [x] T24 API, fila e configuração: `KnowledgeIngestionQueue` no `infra` (base comum com a `RuleConsistencyQueue`), fila fake em `apps/api/tests/helpers.ts`, storage em arquivo e embedder fake na app de teste, `config.ts` com storage e embeddings, dependência `@issue-pilot/knowledge`. Teste primeiro, em `apps/api/tests/knowledge-queue.test.ts`: enfileira com o id da versão; falha e tempo esgotado só logam; `rules-queue.test.ts` continua verde. — **verificação:** o teste falha por classe inexistente e passa depois
- [x] T25 API, enviar: `POST /knowledge/documents` (`@types/multer`, `FileInterceptor`, 413 pelo `ErrorFilter`). Teste primeiro, em `apps/api/tests/knowledge.test.ts`:
  - 202 com versão 1 `pending`, arquivo no storage na chave do modelo de dados, evento `knowledge.document_uploaded`, job enfileirado depois do commit;
  - título padrão do nome do arquivo; validações de título e escopo;
  - 415 por extensão e por conteúdo, 413 acima de 20 MB, com os textos da spec;
  - `scopeId` de outro tenant ou de projeto sem acesso → 404;
  - Developer e Auditor → 403 antes da validação do corpo; PO restrito envia no próprio projeto e no repositório dele, 403 em escopo de tenant, 404 em outro projeto.

  — **verificação:** os casos falham com 404 de rota e passam depois; cenário "Developer não envia documentos" passa
- [x] T26 API, ler: `GET /knowledge/documents` e `GET /knowledge/documents/{documentId}`, com `mappers.ts`. Teste primeiro, no mesmo arquivo: filtros, paginação, `scopeName`, versões da mais nova para a mais antiga, visibilidade por papel e por projeto, 404 de outro tenant, arquivado fora da lista e presente no detalhe. — **verificação:** os casos falham e passam depois
- [x] T27 [P] API, nova versão: `POST /knowledge/documents/{documentId}/versions`. Teste primeiro, no mesmo arquivo: `current_version` sobe; formato pode mudar; documento arquivado → 409; dois envios simultâneos geram versões 2 e 3; permissão pelo escopo gravado. — **verificação:** os casos falham e passam depois
- [x] T28 [P] API, arquivar: `DELETE /knowledge/documents/{documentId}`. Teste primeiro, no mesmo arquivo: 204; some da lista; repetir devolve 204 sem segundo evento; sugeridas pendentes do documento ficam recusadas com `rule.rejected` (`reason: document_archived`); ativas não mudam; permissão pelo escopo gravado. — **verificação:** os casos falham e passam depois
- [x] T29 API, busca: `POST /knowledge/search`. Teste primeiro, no mesmo arquivo (documentos indexados por `ingestDocumentVersion`):
  - sem `repositoryId`, só documentos de tenant; com ele, tenant + projeto + repositório;
  - citação com título e versão; `docTypes` e `limit`; só a versão indexada mais recente; arquivado fora;
  - documento de outro tenant nunca aparece; repositório sem acesso → 404; embedder fora → 503; consumo gravado; Developer pode buscar.

  — **verificação:** os casos falham e passam depois; cenários "Busca cita a fonte", "Isolamento na busca" e "Escopo de projeto" passam
- [x] T30 [P] Desvínculo e origem da regra: `RepositoriesService.unlink` arquiva os documentos do repositório com `knowledge.document_archived` (`reason: repository_unlinked`); `rules/mappers.ts` devolve `sourceDocument`; `catalog-parity.test.ts` com os catálogos de conhecimento. Teste primeiro, em `repositories.test.ts`, `rules.test.ts` e `catalog-parity.test.ts`. — **verificação:** os casos novos falham e passam depois
- [x] T31 Worker: fila `knowledge` com `knowledge.ingest`, `knowledge.rules.suggest` e o agendado `knowledge.ingestion.sweep`; `WorkerDeps` com storage, embedder e sugeridor; `main.ts` e dependências. Teste primeiro, em `apps/worker/tests/knowledge-ingestion.test.ts`:
  - o processador encaminha os três jobs e loga job desconhecido;
  - depois de indexar, enfileira a sugestão só para os quatro tipos elegíveis;
  - a varredura reenfileira ingestão parada e sugestão pendente, e nada além disso.

  — **verificação:** o teste falha por módulo inexistente e passa depois
- [x] T32 e2e com ingestão e backend fechado: `playwright.config.ts` sobe API e worker com `EMBEDDINGS_PROVIDER=fake`, `STORAGE_PROVIDER=fake` e a mesma pasta; `.env.example` e `docker-compose.yml` com as variáveis; `tests/support/world.ts` com os helpers de envio e de espera pela indexação. Depois, `pnpm lint && pnpm typecheck && pnpm test`. — **verificação:** cenário "Nova versão substitui na busca" conduzido pela API passa no e2e; saídas resumidas no Registro; nenhum import do Drizzle, do SDK da Anthropic ou de `@issue-pilot/ai` fora do lugar

## Fase C — Frontend

- [x] T33 [aprovação] Mockup `design/telas/base-de-conhecimento.html`, a partir da tabela de textos da spec e com o CSS base de `regras.html`. Estados: lista com os quatro status, vazio, área de soltar ativa, diálogo de envio (três escopos), erros de formato e de tamanho, falha com o motivo, histórico de versões, nova versão, confirmação de arquivar, só leitura, tema escuro. Em `regras.html`, a linha de origem da sugerida com documento e versão. Textos fora da spec com selo "proposto". — **verificação:** Luigi aprova o mockup e os textos; registro no Registro
- [x] T34 [P] Menu: item **Base de conhecimento** com `knowledge.upload` e `anyScope`, ícone no `app-shell`. Teste primeiro, em `apps/web/tests/menu.test.ts`: aparece para Admin, Tech Lead, PO e PO restrito a um projeto; não aparece para Developer e Auditor. — **verificação:** o teste falha e passa depois
- [x] T35 Tela `/base-de-conhecimento`, lista: `page.tsx`, `knowledge-screen.tsx`, `knowledge-options.ts`; status, tipo, escopo, versão e data (America/Sao_Paulo só na tela); estado vazio; só leitura sem a permissão no escopo; atualização automática enquanto houver "Na fila" ou "Indexando". — **verificação:** e2e da lista (T40) falha por tela ausente e passa depois
- [x] T36 Tela, enviar: área de arrastar e soltar e botão de escolher, validação de formato e tamanho no cliente (teste unitário antes, em `apps/web/tests/`), diálogo de envio, Route Handler `upload/route.ts` que repassa o multipart à API, erros da API na tela. — **verificação:** cenários "Upload e indexação de PDF", "Formato não suportado", "Arquivo grande demais" e "PDF sem texto" passam
- [x] T37 [P] Tela, versões: histórico em diálogo e "Enviar nova versão". — **verificação:** cenário "Nova versão substitui na busca" passa pela tela
- [x] T38 [P] Tela, arquivar: confirmação, server action e aviso. — **verificação:** e2e de arquivar (T40) passa
- [x] T39 [P] Tela Regras: a origem da sugerida cita documento e versão (`rule-options.ts`, `rules-screen.tsx`). — **verificação:** cenários "Regras sugeridas a partir do documento" (RF-010) e "Aprovar regra sugerida" (RF-009) passam
- [x] T40 e2e da tela (`tests/e2e/base-de-conhecimento.spec.ts`): axe sem violações sérias na tela e nos diálogos, em tema claro e escuro; menu por papel; só leitura pelo endereço; arrastar e soltar; arquivar tira da lista; desvincular o repositório arquiva o documento dele; PO restrito não vê ações em documento de tenant. — **verificação:** o arquivo passa inteiro
- [x] T41 Conferência visual: capturas da tela pelo ambiente de teste comparadas com o mockup aprovado (claro, escuro, largura estreita). — **verificação:** sem diferença de texto ou de estrutura; resultado no Registro

## Fase D — Fechamento

- [x] T42 Todos os testes de aceite passando (RF-010, os exemplos novos de RF-001 e RF-009), com `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`. — **verificação:** saída do Playwright no Registro
- [x] T43 `pnpm lint && pnpm typecheck`, `pnpm test` e `pnpm build` verdes. — **verificação:** saídas resumidas no Registro
- [ ] T44 [P] Compose: `docker compose up --build` sobe api e worker com as variáveis novas; enviar um Markdown pelo console e ver o arquivo no MinIO e o job processado no log do worker (sem `VOYAGE_API_KEY`, a versão termina em "Falhou" com o texto genérico). — **verificação:** resultado no Registro
- [x] T45 [P] Atualizar `spec.md` se algo mudou na execução (o mockup passa de "a criar" para aprovado; decisões da execução); `specs/features/README.md` e `design/README.md` com o status; nota "Deixado pronto pela 006" nas specs 007, 008, 011 e 012. — **verificação:** diff revisado
- [ ] T46 [manual] Roteiro com Voyage, Claude API e MinIO reais, num tenant local (não os de teste):
  - enviar um PDF de compliance e um Markdown; ver "Indexado" e os objetos no bucket;
  - buscar pela API e conferir a citação; conferir `ai_usage_records` (`embedding`, `rule_suggestion`);
  - ver as sugeridas na tela Regras com documento e versão; medir o tempo da busca contra o p95 de 800 ms.

  — **verificação:** resultado no Registro; status da spec → concluída
- [x] T47 Adicionar ao `AGENTS.md` as armadilhas novas (no mínimo: embeddings na API e a regra de lint; `EMBEDDINGS_PROVIDER=fake` e `STORAGE_PROVIDER=fake` só em teste e a pasta compartilhada; busca pela versão `indexed` mais recente; FK `NOT VALID`; envio pelo Route Handler; varredura da ingestão). — **verificação:** diff revisado
- [x] T48 Rodar a skill `verificacao` e registrar o resultado. — **verificação:** resultado no Registro

## Registro

<!-- O agente anota aqui decisões tomadas durante a execução e dúvidas que surgirem. -->

- 2026-12-07 — Spec aprovada pelo Luigi. Preparação: branch `feat/006-base-conhecimento` criada a partir da `main` atualizada (a 005 entrou pelo PR #6).
- 2026-12-07 — Antes do plano, oito perguntas foram decididas por ele, seguindo as recomendações (spec › Decisões registradas, Q1 a Q8):
  - mockup criado na fase de frontend e aprovado antes da tela;
  - a API gera o embedding da consulta (Voyage por `@issue-pilot/knowledge`); a Claude API continua só no worker;
  - leitura pela visibilidade do projeto; busca sem repositório só com documentos de tenant; `knowledge.upload` por escopo;
  - três escopos na tela; desvincular o repositório arquiva os documentos dele; documento de projeto arquivado continua na busca;
  - a busca usa a versão `indexed` mais recente;
  - sugestão a cada versão indexada, sem repetir títulos do mesmo documento, com teto de 10; arquivar recusa as pendentes; falha na sugestão não muda o status do documento;
  - "Na fila" ou "Indexando" logo após o envio; a tela se atualiza sozinha;
  - título a partir do nome do arquivo; a nova versão pode mudar de formato.
- 2026-12-07 — Plano aprovado pelo Luigi ("aprovado"), sem ressalvas, com estas decisões:
  - ADR-0009 "Embeddings da consulta na API" aberto na Fase A;
  - FK de `rules.source_document_version_id` criada como `NOT VALID`;
  - dependências novas: `@aws-sdk/client-s3`, biblioteca de PDF (`unpdf`, a confirmar na tarefa) e `@types/multer`; Voyage por `fetch`;
  - storage em arquivo nos testes; adapter S3 com cliente simulado e roteiro manual contra o MinIO;
  - trechos de versões anteriores apagados ao indexar a nova;
  - tamanho do trecho estimado por caracteres; PDF dividido por página e parágrafo;
  - os demais pontos de "Riscos e decisões" do plano.
- 2026-12-07 — Tarefas aprovadas pelo Luigi ("prossiga"). Execução iniciada.
- 2026-12-07 — T01: OpenAPI com os 13 itens do plano; `pnpm contract:check` passa. Além do plano:
  - `title` saiu dos obrigatórios de `KnowledgeUploadInput` (Q8: ausente, vale o nome do arquivo);
  - código de erro novo `SERVICE_UNAVAILABLE` (503 da busca) na descrição de `Error.code` e em `ERROR_CODES`.
- 2026-12-07 — T02: modelo de dados com os 8 itens (seção das três tabelas reescrita, FK de `rules`, eventos, exclusão do repositório, enums, regras de integridade).
- 2026-12-07 — T03: `specs/adr/0009-embeddings-na-api.md`, aceita; `check-placeholders.sh` sem pendência.
- 2026-12-07 — T04: `knowledge-parity.test.ts` e `rules-parity.test.ts` falhavam (31 casos: schemas inexistentes e `Rule.sourceDocument` fora do Zod) e passam (173 testes no pacote). O corpo multipart não entra no helper de paridade (ele lê `application/json`): os campos de texto são conferidos contra as propriedades do schema, sem o arquivo. Textos fora da tabela da spec em `KNOWLEDGE_MESSAGES`, a confirmar com o mockup (T33): "Escolha um arquivo para enviar.", "Escolha o projeto em que o documento vale.", "Escolha o repositório em que o documento vale.", "Documento de escopo tenant não leva projeto nem repositório.", "O título precisa ter ao menos 2 caracteres.", "Não foi possível indexar o documento. Envie o arquivo de novo.", "Este documento foi arquivado e não recebe novas versões.", "A busca está indisponível no momento. Tente de novo em instantes.", e os rótulos dos tipos de documento.
- 2026-12-07 — T05: arquivos em `tests/fixtures/knowledge/` (2,7 KB no total), gerados por `generate.mjs` (versionado ao lado). `*.pdf` e `*.xlsx` marcados como binários no `.gitattributes`. A leitura dos PDFs é conferida na T17 (extração).
- 2026-12-07 — T06: `RF-010-base-de-conhecimento.feature` com os 10 cenários e steps pendentes apontando a tarefa de cada um. "E, ao terminar, …" virou "E ao terminar, …" (o Gherkin exige espaço depois de "E"). `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e -g "Base de conhecimento|RLS em todas|Aprovar regra sugerida"`: 10 pendentes (RF-010), 4 falhando pelo motivo esperado (3 exemplos de RF-001: tabela inexistente; RF-009 "Aprovar regra sugerida": `sourceDocument` ausente), 16 passando.
- 2026-12-07 — T07: as três tabelas em `BUSINESS_TABLES` e `packages/db/tests/knowledge.test.ts` (16 casos). Falham por tabela inexistente (`isolation.test.ts` no `beforeAll`; 17 casos falhando).
- 2026-12-07 — T08 e T09: `packages/domain/tests/knowledge.test.ts` e `knowledge-scope.test.ts` falhavam por função inexistente e passam (179 testes no pacote; `rule-scope.test.ts` verde). `ResolvedScope` com `RuleScope` como apelido. Além do plano: `searchScopesFor` (escopos consultados pela busca), `suggestsRules`, `ingestionOutcomeSource`, prazos da varredura (`KNOWLEDGE_PENDING_STALE_MS` 5 min, `KNOWLEDGE_PROCESSING_STALE_MS` 15 min) e `RULE_SUGGESTIONS_PER_VERSION`.
- 2026-12-07 — T10: migração `0009_knowledge` gerada pelo drizzle-kit, com a parte manual (RLS nas três tabelas, FK `NOT VALID` em `rules`, policies `security_definer_lookup` e a função `knowledge_versions_to_sweep`) e `down/0009_knowledge.sql`. `pnpm db:migrate`, `pnpm db:migrate:down` e `pnpm db:migrate` sem erro. Os 17 casos da T07 passam (89 testes em `knowledge.test.ts`, `isolation.test.ts` e `database.test.ts`). A extensão `vector` já vinha do `db:bootstrap`.
- 2026-12-07 — T11 a T13: `knowledge-repo.test.ts` (22 casos) falhava por `knowledgeRepo` inexistente e passa. Decisões:
  - a chave do storage é montada no repositório (`knowledgeStorageKey`), porque a versão só é conhecida depois do `UPDATE` que abre a versão nova; o arquivo é gravado dentro da transação do envio (se o storage falhar, nada é gravado no banco);
  - `markVersionIndexed` trava a linha do documento: versão mais antiga que termina depois de uma mais nova fica `indexed` sem trechos (`superseded`) e não rebaixa `indexed_version`;
  - `releaseVersionForRetry` devolve a versão a `pending` quando a falha é passageira, para a nova tentativa do job poder assumi-la;
  - pgvector 0.8.7 na imagem: a busca liga `hnsw.iterative_scan = relaxed_order` na transação, e o teste do tenant pequeno entre 300 trechos de outro tenant recebe os 5 resultados.
- 2026-12-07 — T14: casos novos de `rules-repo.test.ts` falhavam (`listRuleTitlesFromDocument` e `rejectSuggestedRulesOfDocument` inexistentes; `sourceDocument` ausente) e passam; 252 testes no pacote `db`. `RuleView.sourceDocument` vem por LEFT JOIN. Os testes de `packages/db` e `packages/rules` que inventavam o id da versão passam a criar documento e versão reais (15 testes de `packages/rules` verdes); os da API e do e2e são ajustados na T30 e na T32.
- 2026-12-07 — T15: formato da API da Voyage conferido na documentação (`POST /v1/embeddings`, `input`, `model`, `input_type`, `output_dimension`; `data[].index`, `usage.total_tokens`; até 1.000 textos e 320 mil tokens por pedido no `voyage-3.5`). `embeddings.test.ts` falhava por módulo inexistente e passa (16 casos). Lotes de 64 textos, tempo limite de 10 s. `EMBEDDINGS_DIMENSIONS` diferente de 1024 impede a subida (é o tamanho da coluna). O subcaminho `@issue-pilot/ai/embeddings` reexporta `redactSecrets` e `AiUsage`, para `packages/knowledge` não precisar do pacote inteiro. Observação: a documentação da Voyage lista o `voyage-3.5` como geração anterior (a atual é a família `voyage-4`); o modelo continua sendo o do ADR-0007 e é configurável por `EMBEDDINGS_MODEL`.
- 2026-12-07 — T16: `suggestion.test.ts` falhava por função inexistente (15 casos) e passa; 71 testes no pacote `ai`. O que os dois adapters da Claude API têm em comum foi para `anthropic/shared.ts` (cliente no primeiro uso, consumo por modelo, leitura da saída depois do `stop_reason`); os testes do juiz da 005 continuam verdes. Esforço `high`, como o da checagem de consistência. O fake sugere "Nunca registrar dados pessoais em logs" para texto com "dados pessoais" e "Migrações precisam ser reversíveis" para texto com "migrações".
- 2026-12-07 — T17 a T19: `extraction.test.ts`, `chunking.test.ts` e `storage.test.ts` falhavam por módulo inexistente (28 casos) e passam. Decisões:
  - biblioteca de PDF: `unpdf` 1.9.1 (MIT, `engines: node >= 22`). A 3.0.0 declara Node 24+ e o projeto roda em Node 22 (`.nvmrc`, imagem `node:22-alpine`). Extração conferida nos dois arquivos de exemplo em Node 24 (local) e Node 22 (contêiner): texto com acentos correto, PDF sem texto devolve página vazia, PDF corrompido lança `InvalidPDFException` (aqui, `UnreadableFileError` com mensagem fixa). Isso fecha a conferência dos PDFs da T05;
  - `@aws-sdk/client-s3` 3.1186; com `S3_ENDPOINT` (MinIO) o cliente usa endereçamento por caminho; sem chaves no ambiente vale a cadeia padrão do SDK;
  - Markdown: `.md` e `.markdown` em UTF-8 válido e sem byte nulo; o chunking divide nos títulos (fora de bloco de código), repete o título em cada pedaço de seção longa e não gera trecho para seção só com título;
  - PDF: a biblioteca devolve as linhas sem linha em branco entre parágrafos, então o corte é por página e por linha; páginas curtas ficam no mesmo trecho;
  - textos novos, fora da tabela da spec, a confirmar com o mockup (T33): "O arquivo está vazio. Envie um arquivo com texto." (Markdown vazio) e "Não foi possível ler o arquivo. Confira se ele não está corrompido ou protegido por senha." (arquivo ilegível). Ficam em `INGESTION_ERROR_MESSAGES` (domínio) e em `KNOWLEDGE_MESSAGES` (contracts).
- 2026-12-07 — T20 e T21: `ingestion.test.ts` falhava por função inexistente (15 casos) e passa; 43 testes no pacote `knowledge`. A falha passageira devolve a versão a `pending` e sobe o erro; com `lastAttempt` (última tentativa do job) vira `failed` com o texto genérico. A busca gera o embedding fora da transação e grava o consumo numa transação própria. `packages/knowledge` reexporta `EmbeddingsUnavailableError`, `FakeEmbedder` e `Embedder`, que a API usa sem importar `@issue-pilot/ai`.
- 2026-12-07 — T22: `packages/rules/tests/suggestion.test.ts` (12 casos). Teste e implementação foram escritos no mesmo passo; conferi depois que, sem a exportação de `suggestRulesFromDocument`, 11 casos falham com "is not a function", e com ela os 27 testes do pacote passam. Além do plano: versão que já não é a indexada do documento é pulada (`superseded`), e falha sem resposta (rede, sem chave) sobe sem encerrar a versão, para a varredura tentar de novo. A paridade das categorias e severidades do sugeridor com o domínio é conferida aqui.
- 2026-12-07 — T23: casos novos de `boundaries.test.ts` (5 falhando: `packages/knowledge` podia importar `@issue-pilot/ai` inteiro; S3 e `unpdf` liberados fora de `packages/knowledge`) passam; 21 testes. As regras de IA da 005 não tinham teste e ganharam os delas. `pnpm lint` verde.
- 2026-12-07 — Observação de ferramenta: escapes `\uXXXX` escritos por mim chegam ao arquivo como o caractere literal. Dois regex de acentos e a remoção do BOM saíram assim e foram corrigidos (escape explícito nos regex; `String.fromCharCode(0xfeff)` para o BOM). Varredura do repositório por esses caracteres: só resta `apps/web/.../templates-de-tarefa/field-key.ts`, que já estava assim antes desta feature.
- 2026-12-07 — T24: `knowledge-queue.test.ts` falhava ("BullKnowledgeIngestionQueue is not a constructor", 3 casos) e passa; `rules-queue.test.ts` continua verde (10 testes nos dois). As duas filas usam a mesma base (`BullEnqueuer`). `InfraModule` ganhou `KNOWLEDGE_SERVICES` (storage e embedder de `createKnowledgeServices`) e `KNOWLEDGE_INGESTION_QUEUE`; a app de teste usa storage em arquivo numa pasta temporária, embedder fake e fila fake. Dependências: `@issue-pilot/knowledge` na API e `@types/multer` (dev).
- 2026-12-07 — T25 a T29: `apps/api/tests/knowledge.test.ts` (26 casos) falhava com 404 de rota (25 casos; o 401 sem sessão já passava) e passa. Decisões:
  - o erro de tamanho do multer vira o 413 com o texto da spec num interceptor próprio (`KnowledgeUploadInterceptor`), em vez de mexer no `ErrorFilter`: a mensagem genérica de 413 continua valendo para o resto da API;
  - o guard de permissão roda antes do interceptor: quem não tem `knowledge.upload` recebe 403 sem o arquivo ser lido;
  - o arquivo vai para o storage dentro da transação que cria a versão; se o storage falhar, nada é gravado;
  - o nome do arquivo é lido como UTF-8 (o multer entrega o cabeçalho em latin1);
  - PO restrito a um projeto recebe 403 em documento de tenant (ele lê, mas não gerencia) e 404 em documento de outro projeto;
  - eventos `knowledge.document_uploaded` e `knowledge.document_archived` (`reason: manual`); arquivar grava um `rule.rejected` (`reason: document_archived`) por sugerida pendente.
- 2026-12-07 — T30: os casos novos falhavam (documento do repositório não era arquivado no desvínculo; `sourceDocument` ausente na resposta) e passam. `repositories.test.ts` e `rules.test.ts` passam a criar documento e versão reais (`seedDocumentVersion` nos helpers). `catalog-parity.test.ts` confere tipos, status, rótulos e os motivos de falha da ingestão entre domínio e contracts. API inteira: 368 testes verdes; `tsc` e `eslint` da API sem erro.
- 2026-12-07 — T31: `apps/worker/tests/knowledge-ingestion.test.ts` falhava por módulo inexistente e passa (8 casos; 26 testes no worker). Fila `knowledge` com concorrência 2 e varredura a cada 10 minutos. A última tentativa do job é `attemptsMade + 1 >= attempts`. Falha ao enfileirar a sugestão depois de indexar só loga (a varredura encontra a versão sem `rules_suggested_at`). A varredura recebe o instante como parâmetro, e o teste a chama com "daqui a 10 minutos" em vez de envelhecer linhas no banco.
- 2026-12-07 — T32: `playwright.config.ts` sobe API e worker com `EMBEDDINGS_PROVIDER=fake`, `STORAGE_PROVIDER=fake` e a mesma `STORAGE_FAKE_DIR`; `.env.example` com `STORAGE_PROVIDER` e `STORAGE_FAKE_DIR`; `docker-compose.yml` com bucket, região e credenciais do MinIO local por padrão (a api e o worker sobem sem `.env`). `tests/support/world.ts` ganhou `uploadDocument`, `waitForIngestion`, `indexDocument`, `searchKnowledge` e `seedDocumentVersion` (usado pelos steps e pelo e2e de Regras, que inventavam o id da versão). Steps de RF-010 conduzidos pela API implementados; os de tela continuam pendentes até a Fase C. `seedKnowledge` no cenário de RLS de RF-001.
  - `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e -g "Base de conhecimento|RLS em todas|Aprovar regra sugerida|Regras"`: RF-010 com 5 cenários passando ("Busca cita a fonte", "Isolamento na busca", "Escopo de projeto", "Nova versão substitui na busca", "Developer não envia documentos") e 5 pendentes de tela; RF-009 e o e2e de Regras verdes, com "Aprovar regra sugerida" conferindo `sourceDocument`; os 19 exemplos de RLS de RF-001 passam.
  - Backend fechado: `pnpm lint` (eslint + prettier), `pnpm typecheck` (18 tarefas) e `pnpm test` verdes: domain 179, integrations 128, contracts 173, ai 71, config 21, web 14, db 252, knowledge 43, rules 27, api 368, worker 26 (1.302 testes). Nenhum import do Drizzle, do SDK da Anthropic, de `@issue-pilot/ai` na API ou do S3 fora do lugar (regras de lint com teste).
- 2026-12-07 — T34: os casos novos de `apps/web/tests/menu.test.ts` falhavam (item ausente; 2 casos) e passam (15 testes no pacote web). Item **Base de conhecimento** no fim do menu, com `knowledge.upload` em qualquer escopo e o ícone de livro aberto.
- 2026-12-07 — T33: mockup `design/telas/base-de-conhecimento.html` escrito e aguardando a aprovação do Luigi (tarefa ainda aberta). Conferido em navegador sem interface: os 21 estados sem erro de script e sem dois diálogos abertos ao mesmo tempo; capturas em tema claro, escuro e largura de 420 px (o menu de seis itens quebra em linhas, sem rolagem horizontal). Em `design/telas/regras.html`, a origem da sugerida passou a "Sugerida a partir de politica-lgpd.pdf · versão 1." (selo "proposto · pendente (feature 006)"). Decisões de tela embutidas, para confirmar:
  - área de soltar no topo, um arquivo por vez; soltar ou escolher confere formato e tamanho na hora e abre o diálogo "Enviar documento" (título, tipo, escopo com projeto e repositório);
  - lista com título, versão, status (cor só no ponto), tipo, escopo, quem enviou, data e tamanho; o motivo da falha aparece no próprio item; documento com versão nova em andamento mostra "A versão 1 continua respondendo às buscas até a versão 2 ser indexada.";
  - filtros de status, tipo e escopo, e paginação;
  - histórico em diálogo, com o selo "Em uso na busca" na versão indexada;
  - "Enviar nova versão" em diálogo próprio (só o arquivo; título, tipo e escopo não mudam);
  - arquivar pede confirmação e avisa das regras sugeridas;
  - PO restrito a um projeto não vê ações nos documentos da empresa; quem só lê não vê a área de envio nem as ações;
  - não há busca nesta tela (é a ferramenta `search_knowledge` do plugin, feature 007).
  - Textos "proposto" (fora da tabela da spec): subtítulo da página; "PDF ou Markdown (.md), até 20 MB por arquivo."; "Solte o arquivo para enviar."; rótulos dos filtros (Status, Tipo de documento, Escopo); "A lista se atualiza sozinha enquanto houver documento na fila ou indexando."; "Histórico"; "Enviado por {nome} em {data} · {tamanho}"; "A versão {n} continua respondendo às buscas até a versão {m} ser indexada." e "A versão {n} continua respondendo às buscas."; "{n} documentos"; estados vazios ("Nenhum documento ainda." com a frase de apoio; "Nenhum documento com esses filtros." e "Limpar filtros"); diálogo de envio ("Enviar documento", "Título" e a ajuda, "Tipo de documento" e a ajuda, "Escopo" e a ajuda, "Enviar", "Enviando…"); validações ("O título precisa ter ao menos 2 caracteres.", "Escolha o projeto em que o documento vale.", "Escolha o repositório em que o documento vale."); motivos de falha ("O arquivo está vazio. Envie um arquivo com texto.", "Não foi possível ler o arquivo. Confira se ele não está corrompido ou protegido por senha.", "Não foi possível indexar o documento. Envie o arquivo de novo."); histórico ("Histórico de {título}", "{arquivo} · {tamanho} · enviada por {nome} em {data}", "Em uso na busca"); nova versão ("Enviar nova versão de {título}", "Arquivo", as duas ajudas, "Este documento foi arquivado e não recebe novas versões."); arquivar ("Arquivar {título}?" e o texto da confirmação); avisos ("Documento enviado. A indexação começa em instantes.", "Nova versão enviada.", "Documento arquivado."); avisos de permissão (PO restrito e só leitura); rótulos dos tipos de documento (Compliance, Regras de negócio, Arquitetura, Guia de código, Glossário, ADR, Documentação de API); na tela Regras, "Sugerida a partir de {título} · versão {n}.". Texto da API sem tela: "A busca está indisponível no momento. Tente de novo em instantes." (503 da busca) e "Escolha um arquivo para enviar." (envio sem arquivo).
- 2026-12-07 — T33: Luigi aprovou o mockup `design/telas/base-de-conhecimento.html`, as decisões de tela e os textos "proposto" (resposta "aprovado"). Os textos passam a valer como texto da interface; a tabela da spec é atualizada na T45.
- 2026-12-07 — T35 e T36 (testes antes): `apps/web/tests/knowledge-options.test.ts` falhava por módulo inexistente (14 casos: validação de formato e tamanho no cliente, tamanho por extenso, filtros na query, textos calculados) e passa; 29 testes no pacote web. Tela em `apps/web/app/(console)/base-de-conhecimento/` (`page.tsx`, `knowledge-screen.tsx`, `knowledge-options.ts`, `actions.ts`, `upload/route.ts`). Decisões:
  - filtros e página na query: `?status=` e `?tipo=` (valores do contrato), `?escopo=` (`empresa` ou o id de um projeto; o projeto traz os documentos dos repositórios dele), `?pagina=`;
  - a lista se recarrega a cada 3 s enquanto houver documento "Na fila" ou "Indexando" na página; o aviso "A lista se atualiza sozinha…" só aparece nesse caso, para qualquer usuário (no mockup ele aparecia sempre, menos para quem só lê);
  - o histórico usa as versões que já vêm na lista (sem outra chamada) e acompanha a atualização automática;
  - o envio passa pelo Route Handler `POST /base-de-conhecimento/upload` (`?documentId=` para nova versão): repassa o multipart em fluxo, com a sessão do servidor, e devolve a resposta da API como veio. Confere a origem do pedido (como as server actions) e responde 413 pelo `content-length` antes de repassar;
  - **`experimental.proxyClientMaxBodySize: "22mb"` em `apps/web/next.config.ts`**: o proxy do Next (`proxy.ts`) guarda o corpo só até 10 MB por padrão e corta o resto. Conferido: sem a opção, o teste de 12 MB do e2e falha com "Request body exceeded 10MB"; com ela, passa;
  - falha de rede no envio mostra "Erro inesperado." (o texto padrão que o console já usa), sem texto novo;
  - `EMBEDDINGS_FAKE_DELAY_MS` (só no embedder fake, só em teste; 2 s no `playwright.config.ts`): atrasa os embeddings de documento para a tela chegar a mostrar "Na fila"/"Indexando". Sem isso o worker terminava antes de a lista recarregar e o cenário "Upload e indexação de PDF" ficava instável. Teste antes em `packages/ai/tests/embeddings.test.ts` (2 casos falhando, "expected 0 to be greater than or equal to 110"; 73 testes no pacote depois). A busca (`query`) não espera.
- 2026-12-07 — T37 a T39: os passos de tela de `conhecimento.steps.ts` saíram de `pending`. Primeira execução pela tela: 8 de 10 cenários de RF-010; "Formato não suportado" e "Arquivo grande demais" falhavam porque o nome do arquivo e a mensagem dividiam o mesmo elemento (o passo "vejo {string}" procura o texto exato). Com a mensagem em elemento próprio, os 10 passam. "Nova versão substitui na busca" e "a versão 1 continua listada no histórico" agora passam pela tela (diálogos "Enviar nova versão" e "Histórico"); "Regras sugeridas a partir do documento" confere "Sugerida a partir de politica-lgpd.pdf · versão 1." na aba Sugeridas pela IA. Regra sem documento resolvido (dado antigo) mantém o texto genérico da 005.
- 2026-12-07 — T40: `tests/e2e/base-de-conhecimento.spec.ts`, 10 testes. Falhas na primeira execução e correções:
  - axe (contraste 4,34:1): texto de apoio cinza sobre o fundo `muted` na área de envio e no cartão do arquivo. O texto passou para a cor normal, na tela e no mockup (`.dropzone .help, .file-chip .subtle`);
  - filtros: o teste mexia no segundo filtro antes de a navegação do primeiro terminar; passa a esperar a lista;
  - largura de 420 px: a página tinha 595 px de rolagem horizontal, porque o menu do console (`app-shell.tsx`, anterior a esta feature) não quebrava em linhas. O `nav` ganhou `flex-wrap` em tela estreita, como no mockup aprovado; vale para todas as telas do console.
  Cobertura: axe sem violação séria em tema claro e escuro (lista, formato recusado, enviar, histórico, nova versão, arquivar, filtro vazio, só leitura, PO restrito, largura estreita); menu por papel; só leitura pelo endereço; PO restrito (sem ações em documento da empresa, sem o escopo "Toda a empresa" no envio); arrastar e soltar com arquivo de 12 MB; erros da API no diálogo (415 pelo conteúdo, 409 de documento arquivado); filtros; paginação (21 documentos, página além da última); arquivar (recusa a sugerida pendente e tira da busca); documento de repositório arquivado no desvínculo.
- 2026-12-07 — T41: capturas da tela real (ambiente de teste) comparadas com o mockup aprovado: lista em tema claro e escuro, enviar (com erro de projeto), histórico, nova versão, arquivar, formato recusado e 420 px. Sem diferença de texto ou de estrutura. Diferenças aceitas: o botão nativo do campo de arquivo aparece no idioma do navegador ("Choose File" no Chrome de teste), como no mockup; a ordem da lista é alfabética pelo título.
- 2026-12-07 — T42: `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`: **157 passaram, 2 pulados** (56,9 s). Os pulados são os cenários pendentes das features 007 (tokens de CLI) e 010 (conta Jira), anteriores a esta feature. RF-010: 10 de 10; os exemplos novos de RLS de RF-001 e "Aprovar regra sugerida" de RF-009 passam.
- 2026-12-07 — T43: `pnpm lint` (eslint + prettier) e `pnpm typecheck` (18 tarefas + `tsc` dos testes) sem erro; `pnpm test`: contracts 173, ai 73, domain 179, integrations 128, web 29, config 21, knowledge 43, db 252, rules 27, api 368, worker 26 (1.319 testes); `pnpm build`: 11 tarefas. O typecheck dos testes pegou uso de tipos do DOM no e2e novo; o código de página passou a ir como texto, como nos outros testes.
- 2026-12-07 — T44 (parcial, tarefa aberta): `docker compose up -d --build` subiu api, worker e web saudáveis com o código novo; o worker loga "worker pronto" com as filas `integrations`, `rules` e `knowledge` (prefixo `bull`); `/api/health` responde 200, `/base-de-conhecimento` redireciona para o login, e `POST /base-de-conhecimento/upload` e `GET /api/knowledge/documents` sem sessão respondem 401; o bucket `issue-pilot-knowledge` existe no MinIO. O `.env` local já tem `VOYAGE_API_KEY` e `ANTHROPIC_API_KEY`. Enviar um Markdown pelo console e ver o arquivo no MinIO e o job no log do worker **não foi feito**: o console do compose pede o login da WorkOS. Fica junto do roteiro da T46.
- 2026-12-07 — T45: `spec.md` com o mockup aprovado, a tabela dos textos aprovados com o mockup, as decisões da execução e o status "implementada; falta o roteiro manual (T46)". `specs/features/README.md` e `design/README.md` atualizados; nota "Deixado pronto pela 006" nas specs 007, 008, 011 e 012.
- 2026-12-07 — T47: `AGENTS.md` com oito armadilhas novas (embeddings na API e a regra de lint; fakes só em teste, pasta compartilhada e o atraso do embedder fake; busca pela versão `indexed` mais recente e arquivamentos; FK `NOT VALID`; ingestão e varredura; envio pelo Route Handler e o limite de corpo do proxy do Next; tela e contraste; código de página nos testes e `replace` com `$`). A armadilha da 005 sobre IA no servidor passou a citar a exceção do ADR-0009.
- 2026-12-07 — T48, skill `verificacao`:
  - Comandos: `pnpm lint`, `pnpm typecheck`, `pnpm contract:check` e `pnpm test` (1.319 testes) sem falha; `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` com 157 passando e 2 pulados (cenários pendentes das features 007 e 010). Nenhum teste desativado.
  - Spec: os 10 cenários de RF-010 têm teste de aceite e passam (7 pela tela, 3 pela API: busca, isolamento e escopo, que não têm tela nesta feature). Fora da tabela original da spec, só o que o mockup aprovado trouxe (filtros, paginação, histórico em diálogo) e o que está nas "Decisões da execução".
  - Contrato: rotas, corpos, códigos (202, 400, 403, 404, 409, 413, 415, 503) e erros conferidos pelos testes de paridade Zod × OpenAPI e pelos testes da API; `contracts/modelo-de-dados.md` descreve as três tabelas, a FK e a migração `0009_knowledge` (com `down`).
  - Interface: capturas da tela real comparadas com o mockup (T41), em tema claro, escuro e 420 px; textos da tabela da spec conferidos no aceite e no e2e.
  - Higiene: variáveis novas no `.env.example` (`STORAGE_*`, `S3_*`, `EMBEDDINGS_*`, `VOYAGE_API_KEY`, e a menção a `EMBEDDINGS_FAKE_DELAY_MS`); nenhum `console.log`; nenhum `.env` no diff; os logs novos levam ids, status e motivo em código, nunca título, nome de arquivo, conteúdo ou mensagem de erro de banco.
  - Em aberto: T44 (envio pelo console do compose) e T46 (roteiro com Voyage, Claude API e MinIO reais), que dependem do login do Luigi na WorkOS. Observação: o `voyage-3.5` do ADR-0007 aparece na documentação da Voyage como geração anterior. Nada foi commitado.
- 2026-12-08 — Incidente no compose (depois da T44) e correção, com autorização do Luigi:
  - O que houve: ao reconstruir o compose, o worker em modo real passou a rodar a varredura `knowledge.ingestion.sweep`. O banco local é o mesmo dos testes, e os testes deixavam versões indexadas sem `rules_suggested_at`. A varredura as reenfileirou e o worker chamou a Claude API de verdade: 112 chamadas `rule_suggestion` (`claude-sonnet-5-5`, 126.239 tokens de entrada e 18.264 de saída, entre 00:00:02 e 00:01:43 UTC), com 112 regras sugeridas gravadas em tenants de teste. Worker parado assim que foi visto, com 176 jobs ainda na fila.
  - Limpeza: 320 versões indexadas de tenants de teste marcadas com `rules_suggested_at` e 164 versões `pending`/`processing` de teste encerradas como `failed` (SQL direto no banco local, excluindo o tenant real `minha-empresa`). A fila do Redis não foi apagada: havia nela o job de um documento real do Luigi. Com o worker religado, os 177 jobs de teste restantes terminaram como `skipped`/`already_suggested`, sem chamada de IA.
  - Prevenção: `tests/support/retire-test-knowledge.ts` marca, no fim da execução, as versões dos tenants criados durante ela (sugestão feita; fila e andamento encerrados). Roda uma vez no fim de `pnpm test` (`scripts/dev/test-with-cleanup.ts`, que passou a ser o script `test` da raiz) e no fim do Playwright (`globalSetup`). Usa `DATABASE_ADMIN_URL`; sem ela, não faz nada. Primeira tentativa, por pacote no `globalSetup` do Vitest, foi descartada: a limpeza de um pacote marcava versões que outro ainda testava em paralelo (1 teste de `packages/rules` falhou). O script lê só a URL do banco do `.env`: carregar o arquivo inteiro passava o `NODE_ENV` dele aos testes (9 testes de `packages/integrations` falharam).
  - Conferido: depois de `pnpm test` (1.319 testes) e do e2e completo (157 passando, 2 pulados), a função `knowledge_versions_to_sweep` com os limites em "agora" não devolve nenhuma linha. `pnpm lint` e `pnpm typecheck` sem erro. Limite conhecido: rodar os testes de um pacote direto (`pnpm --filter … test`) ou interromper a execução não passa pela limpeza.
- 2026-12-08 — T44/T46 (parcial, tarefas abertas): o Luigi enviou "TERMO-DE-COMPLIANCE.pdf" (compliance) pelo console do compose, no tenant `minha-empresa`. O worker indexou a versão com a Voyage real (3 trechos; `ai_usage_records`: `embedding`, `voyage-3.5`, 2.212 tokens) e a Claude API sugeriu 10 regras (`rule_suggestion`, `claude-sonnet-5-5`, 4.276 de entrada e 1.319 de saída), que estão como `suggested` no tenant. Falta do roteiro: conferir o objeto no bucket, enviar um Markdown, buscar pela API e conferir a citação, ver as sugeridas na tela Regras com documento e versão, e medir a busca contra o p95 de 800 ms.
- 2026-12-08 — Correções da revisão independente (pedido do Luigi: "corrija tudo, incluindo as ressalvas"):
  - Bloqueio 1, laço de reprocessamento: a gravação dos trechos (`markVersionIndexed`) ficava fora do tratamento de erro da ingestão; uma recusa persistente do banco deixava a versão em `processing`, e a varredura a retomava a cada 15 minutos gerando embeddings de novo, sem chegar a `failed`. Agora a falha na gravação é passageira como as outras (volta a `pending`; na última tentativa, `failed` com o texto genérico). Gatilho plausível tratado na origem: a extração tira caracteres de controle (o PDF.js pode devolver `U+0000`). Testes novos em `packages/knowledge/tests/ingestion.test.ts` (vetor de dimensão errada como recusa persistente; NUL no texto) e `extraction.test.ts`.
  - Bloqueio 2, testes × worker do compose: migração `0010_knowledge_sweep_grace` (com `down`): a varredura só reenfileira a sugestão de versão indexada há mais de 15 minutos (`KNOWLEDGE_SUGGEST_STALE_MS`) e não reenfileira ingestão de documento arquivado. `retire-test-knowledge.ts` passou a marcar a cada minuto, durante a execução, as versões indexadas há mais de 2 minutos dos tenants da execução (no fim, todas), e grava o texto do catálogo (`INGESTION_ERROR_MESSAGES.failed`) em vez de "Encerrada no fim dos testes."; `test-with-cleanup.ts` chama o Turborepo com `spawn` assíncrono (com `spawnSync` a marcação periódica não rodaria).
  - Desperdício de embeddings: o worker não assume versão de documento arquivado (`claimVersionForIngestion`) nem gera embeddings de versão que já nasce superada.
  - Ressalvas: NUL no título é tirado antes de gravar (antes era 500; NUL no nome do arquivo o multipart já recusa com 400, conferido em teste); o Route Handler de envio responde 502 com "Erro inesperado. Tente de novo em instantes." quando a API não responde; `KNOWLEDGE_MAX_FILE_BYTES`, `assertFileSize` e `FileTooLargeError` duplicados/sem uso saíram de `packages/knowledge` (o limite fica em `@issue-pilot/contracts`); a confirmação de arquivar é `alertdialog`; quem só lê não vê a nota da atualização automática; o aviso de envio restrito lista só projetos ativos; testes do 413 em `/versions`, do arquivo com 0 byte e do NUL no título; o teste do atraso do embedder fake usa relógio simulado. Textos fora da spec registrados na spec (tabela da revisão).
  - Banco local: limpeza manual (como a de `retire-test-knowledge.ts`) das versões de duas execuções diretas do `vitest` feitas durante a correção (42 marcadas como sugeridas, 29 encerradas); as 197 versões de teste com "Encerrada no fim dos testes." passaram ao texto do catálogo. Depois disso, `knowledge_versions_to_sweep` com os limites uma hora à frente não devolve nenhuma linha.
  - Conferido: `pnpm lint`, `pnpm typecheck` e `pnpm contract:check` sem erro; `pnpm test` com 1.324 testes passando (worker do compose parado durante a execução); `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` com 157 passando e 2 pulados (os mesmos cenários pendentes das 007 e 010). Migração `0010` aplicada no banco local; worker do compose reconstruído e religado com o código novo. Seguem abertas a T44 e a T46 (roteiro com fornecedores reais, que dependem do login do Luigi).
- 2026-12-08 — Correções da segunda revisão independente (pedido do Luigi: "corrigir com as sugestões"):
  - B1, arquivar × sugestão de regras: a transação que grava as sugeridas trava a linha do documento em `share` antes de reler o status (`knowledgeRepo.findVersion(tx, id, { lockDocument: "share" })`). Teste novo em `packages/rules/tests/suggestion.test.ts`: o arquivamento roda sem commit enquanto o modelo responde. Sem a trava, o teste falha (`{ status: "suggested", rules: 1 }` no lugar de `skipped/archived`, com a sugerida pendente); com ela, passa.
  - Texto da sugestão sem as repetições do chunking (`documentTextFromChunks`): saem o título repetido e a sobreposição dos pedaços seguintes da mesma seção. Três casos novos; conferido também com a saída real do `chunkDocument` (Markdown de uma seção longa e PDF: o texto final tem o tamanho do original, sem parágrafo faltando nem repetido).
  - Envio pelo console: `sendKnowledgeFile` foi para `knowledge-options.ts` (testável) e, sem resposta legível ou sem rede, mostra "Erro inesperado. Tente de novo em instantes." (antes, "Erro inesperado."); o Route Handler usa o mesmo texto. Três casos novos em `apps/web/tests/knowledge-options.test.ts`, que falhavam ("sendKnowledgeFile is not a function") e passam. "Repositórios vinculados ao projeto escolhido." (do mockup aprovado) entrou na tabela de textos da spec.
  - Domínio: `nextIngestionStatus`, `ingestionOutcomeSource` e `documentAppliesToRepository` saíram (previstos no plano, sem uso fora dos testes; o ciclo é gravado em `packages/db`, que não depende do domínio). Saíram com eles os 15 casos que os testavam.
  - Registrados na spec: limite conhecido da busca (`hnsw.max_scan_tuples`), envio em projeto arquivado só barrado na tela, custo sem teto (busca sem limite de frequência e documento sem teto de trechos). Pergunta em aberto na 007 sobre o limite de frequência da busca.
  - Conferido: `pnpm lint` e `pnpm typecheck` sem erro; `pnpm test` com 1.316 testes (domain 164, web 32, rules 31; os demais como antes); `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` com 157 passando e 2 pulados (os mesmos de antes). Worker do compose parado durante as execuções diretas do `vitest` em `packages/rules`; as versões que elas deixaram (12 indexadas sem sugestão e 2 na fila, em tenants de teste) foram marcadas como na limpeza de `retire-test-knowledge.ts`, e `knowledge_versions_to_sweep` com os limites uma hora à frente não devolve nenhuma linha.
  - Incidente encontrado ao religar o worker (fora da 006, mas da mesma família do incidente anterior): a varredura diária `rules.consistency.sweep` (feature 005, 04:30 UTC) rodou atrasada às 12:35:42 UTC e enfileirou de uma vez as regras ativas de todos os tenants com consistência pendente. As regras criadas pelos testes nunca são conferidas (os testes usam fila simulada), então quase todas estão pendentes. Entre 12:35 e 13:15 UTC, o worker do compose fez 1.036 chamadas reais `consistency_check` (`claude-sonnet-5-5`, cerca de 1,94 milhão de tokens de entrada e 69 mil de saída), todas em tenants de teste; umas 26 delas depois de eu religar o worker às 13:14. Worker parado de novo às 13:15:19 UTC. Restam 3.788 jobs em `bull:rules:wait`, 4 deles do tenant real `minha-empresa`. Fila e banco não foram alterados: a limpeza e a prevenção dependem de decisão do Luigi.
  - Resolução do incidente (decisão do Luigi: "marcar e prevenir"): 4.167 regras ativas de 1.410 tenants de teste marcadas como conferidas na versão atual (SQL no banco local; o tenant real `minha-empresa` ficou de fora). `tests/support/retire-test-knowledge.ts` virou `retire-test-ai-work.ts` e passou a marcar também as regras ativas dos tenants da execução como conferidas (a cada minuto as sem mudança há mais de 2 minutos; no fim, todas); `scripts/dev/test-with-cleanup.ts`, `playwright.config.ts` e a armadilha do `AGENTS.md` foram atualizados (a armadilha agora manda conferir as filas antes de religar o worker). Conferido: `pnpm lint`, `pnpm typecheck`, `pnpm test` (1.316) e o e2e (157 passando, 2 pulados) depois da mudança. Duas rodadas intermediárias do `pnpm test` tiveram falha intermitente sem relação com a mudança (uma `CONNECTION_CLOSED` em `db/tests/isolation.test.ts`; dois estouros de 15 s em `worker/tests/jira-webhooks-refresh.test.ts`, que percorre as integrações de todos os tenants do banco local); a rodada seguinte passou inteira. Observação: `pnpm test --filter=<pacote>` não passa pela limpeza (o pnpm aplica o filtro e roda o script do pacote); as sobras dessa execução foram limpas à mão. Worker do compose religado às 13:25 UTC com a fila `rules` em 3.788: todos os jobs de teste terminaram como `already_checked`/`not_active`, e as únicas chamadas reais foram as 4 `consistency_check` do tenant real.
- 2026-12-08 — Correções da terceira revisão independente (pedido do Luigi: "corrija achados"):
  - B1, segredo na sobreposição dos trechos: `ingestDocumentVersion` passa o texto inteiro pela varredura de segredos antes do `chunkDocument` (e mantém a varredura por trecho). Teste novo em `packages/knowledge/tests/ingestion.test.ts` (chave privada PEM no fim de um trecho): falha sem a correção (o trecho seguinte trazia as linhas da chave) e passa com ela.
  - S1, Markdown só com títulos: sem nenhum trecho, a versão fica "Falhou" com o texto de arquivo vazio, sem chamar o embedder, e a versão anterior continua na busca. Teste novo no mesmo arquivo.
  - S3, retomada sem fim: coluna `knowledge_document_versions.ingestion_attempts` (migração `0011_knowledge_ingestion_attempts`, com `down`; contrato atualizado antes), somada a cada vez que a versão é assumida; acima de `KNOWLEDGE_MAX_INGESTION_CLAIMS` (5) a versão fica "Falhou" com o texto genérico e o evento, sem baixar o arquivo nem gerar embeddings. Testes em `packages/knowledge/tests/ingestion.test.ts` e `packages/db/tests/knowledge-repo.test.ts`. Migração aplicada no banco local.
  - S2, worker do e2e × banco local: `WORKER_SCHEDULERS=off` (só com `NODE_ENV=test`) no `playwright.config.ts`; o worker deixa de registrar os jobs agendados e remove os que ficaram no Redis (`apps/worker/src/schedulers.ts`, com teste). `.env.example` atualizado.
  - S4, limpeza dos testes com duas execuções ao mesmo tempo: `tests/support/retire-test-ai-work.ts` segura uma trava consultiva por execução e, com outra rodando, só faz a limpeza completa nos tenants criados antes de ela começar. Sem teste automatizado (depende de duas execuções simultâneas); exercitada no `pnpm test` e no e2e desta rodada.
  - Menores: a Voyage devolvendo vetor de tamanho diferente do pedido conta como resposta fora do formato (teste); a busca grava o consumo de uma resposta cobrada e inutilizável (teste na API); a dica "Versão atual" saiu da tela; a pasta do storage fake do e2e é apagada no fim da execução (`tests/support/e2e-storage.ts`).
  - Não corrigido: testes dos ramos próprios do Route Handler de envio (401, 403, 404, 413 pelo `content-length`, 502) e do texto de reserva da origem da regra sugerida; consumo não gravado se a gravação em `ai_usage_records` falhar logo depois de uma resposta da Claude na sugestão de regras. Seguem abertas a T44 e a T46.
  - Conferido: `pnpm lint`, `pnpm typecheck` e `pnpm contract:check` sem erro; `pnpm test` com 1.323 testes passando (worker do compose parado durante a execução); `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` com 157 passando e 2 pulados (os mesmos de antes). Depois do e2e, as filas `e2e` não têm agendamento nem job atrasado.
