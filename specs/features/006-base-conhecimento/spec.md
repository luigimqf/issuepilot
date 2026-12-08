# Feature 006 — Base de conhecimento (RAG básico)

- **Requisitos do PRD:** RF-010
- **Status:** implementada; falta o roteiro manual com Voyage, Claude API e MinIO reais (T46)
- **Aprovada por / em:** Luigi, 2026-12-07

## Objetivo

Permitir o envio de documentos da empresa (PDF e Markdown), indexá-los de forma assíncrona (extração → chunking → embeddings → indexação com metadados) e oferecer busca por similaridade isolada por tenant e escopo, sempre com citação de documento + versão (MCP `search_knowledge`).

## Escopo

**Inclui**
- Upload multipart para storage S3 compatível (prefixo por tenant), nova versão de documento existente e arquivamento.
- Job de ingestão no `apps/worker` (BullMQ): extração de texto (PDF, Markdown), chunking, embeddings, gravação em `knowledge_chunks`, status `pending → processing → indexed | failed`.
- Busca vetorial (pgvector, HNSW) filtrada por tenant (RLS) e escopo aplicável ao repositório.
- Tela **Base de conhecimento**: arrastar e soltar, status da indexação, versões, escopo por projeto.
- Sugestão de regras após a indexação (Claude API no worker), gravadas como `suggested`.

**Não inclui**
- DOCX e TXT; conectores (Confluence, Notion, Google Drive).
- Aprovação das regras sugeridas (feature 005).

## Comportamento esperado

```gherkin
Funcionalidade: Base de conhecimento

  Cenário: Upload e indexação de PDF
    Dado que sou PO
    Quando envio "politica-lgpd.pdf" (tipo "compliance", escopo "tenant")
    Então vejo o documento com status "Na fila" ou "Indexando"
    E, ao terminar, o status muda para "Indexado"
    E um evento "knowledge.document_indexed" é gravado

  Cenário: Busca cita a fonte
    Dado "politica-lgpd.pdf" v1 indexado
    Quando busco "posso logar CPF?" para o repositório "acme/payments"
    Então recebo trechos com a citação "politica-lgpd.pdf · versão 1"

  Cenário: Isolamento na busca
    Dado um documento indexado em "Globex"
    Quando um usuário de "Acme" busca pelo mesmo assunto
    Então nenhum trecho de "Globex" é retornado

  Cenário: Escopo de projeto
    Dado um documento com escopo no projeto "Checkout"
    Quando busco para um repositório do projeto "Pagamentos"
    Então esse documento não aparece

  Cenário: Nova versão substitui na busca
    Dado "guia-api.md" v1 indexado
    Quando envio a versão 2 e ela é indexada
    Então a busca só retorna trechos da versão 2
    E a versão 1 continua listada no histórico

  Cenário: Formato não suportado
    Quando envio "planilha.xlsx"
    Então vejo "Formato não suportado. Envie PDF ou Markdown."

  Cenário: Arquivo grande demais
    Quando envio um PDF acima do limite
    Então vejo "Arquivo muito grande. O limite é 20 MB."

  Cenário: PDF sem texto
    Dado um PDF escaneado sem texto extraível
    Quando a ingestão roda
    Então o documento fica "Falhou" com "Não encontramos texto neste PDF. Envie uma versão com texto selecionável."

  Cenário: Regras sugeridas a partir do documento
    Dado "politica-lgpd.pdf" do tipo "compliance" indexado
    Então a IA sugere regras como "Nunca registrar dados pessoais em logs"
    E elas aparecem em "Sugeridas pela IA" na tela de Regras, citando o documento e a versão

  Cenário: Developer não envia documentos
    Dado que sou Developer
    Quando chamo POST /knowledge/documents
    Então recebo 403 com code "FORBIDDEN"
```

## Interface

- **Telas/mockups:** `design/telas/base-de-conhecimento.html` (aprovado por Luigi em 2026-12-07); a linha de origem da regra sugerida em `design/telas/regras.html`
- **Endpoints (do contrato):** `GET|POST /knowledge/documents`, `GET|DELETE /knowledge/documents/{documentId}`, `POST /knowledge/documents/{documentId}/versions`, `POST /knowledge/search`
- **Entidades afetadas:** `KnowledgeDocument`, `KnowledgeDocumentVersion`, `KnowledgeChunk`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Título | Base de conhecimento |
| Área de upload | Arraste PDFs ou arquivos Markdown aqui, ou clique para escolher. |
| Status | Na fila · Indexando · Indexado · Falhou |
| Formato inválido | Formato não suportado. Envie PDF ou Markdown. |
| Muito grande | Arquivo muito grande. O limite é 20 MB. |
| PDF sem texto | Não encontramos texto neste PDF. Envie uma versão com texto selecionável. |
| Botão nova versão | Enviar nova versão |
| Botão arquivar | Arquivar |

Textos aprovados com o mockup (Luigi, 2026-12-07), fora da tabela original:

| Onde | Texto |
|---|---|
| Subtítulo | Documentos da empresa que a IA usa como contexto, sempre citando o documento e a versão. |
| Só leitura | Você pode consultar os documentos, mas só Admin, Tech Lead e PO podem enviar, versionar ou arquivar. |
| Envio restrito a projetos | Você envia documentos do projeto {projeto} e dos repositórios dele. Os documentos da empresa aparecem só para leitura. |
| Área de upload (apoio) | PDF ou Markdown (.md), até 20 MB por arquivo. |
| Área de upload (arrastando) | Solte o arquivo para enviar. |
| Filtros | Status · Tipo de documento · Escopo (Todos, Toda a empresa, Projeto {nome}) |
| Atualização automática | A lista se atualiza sozinha enquanto houver documento na fila ou indexando. |
| Tipos de documento | Compliance · Regras de negócio · Arquitetura · Guia de código · Glossário · ADR · Documentação de API |
| Linha do documento | Enviado por {nome} em {data} · {tamanho} |
| Versão anterior em uso | A versão {n} continua respondendo às buscas até a versão {m} ser indexada. / A versão {n} continua respondendo às buscas. |
| Total | {n} documentos |
| Sem documentos | Nenhum documento ainda. Envie políticas, guias e decisões da empresa. A IA passa a citá-los nas specs. |
| Filtro sem resultado | Nenhum documento com esses filtros. (botão Limpar filtros) |
| Diálogo de envio | Enviar documento; campos Título, Tipo de documento e Escopo (Toda a empresa, Projeto, Repositório); botões Cancelar e Enviar (Enviando…) |
| Ajuda do título | É o nome que aparece nas citações. Por padrão, o nome do arquivo. |
| Ajuda do tipo | De documentos de Compliance, Regras de negócio, Arquitetura e Guia de código a IA também sugere regras, que ficam para aprovação na tela Regras. |
| Ajuda do escopo | A busca só usa o documento para os repositórios em que ele vale: todos, os do projeto ou só o repositório escolhido. |
| Ajuda do repositório (escopo Repositório) | Repositórios vinculados ao projeto escolhido. |
| Título curto | O título precisa ter ao menos 2 caracteres. |
| Sem projeto | Escolha o projeto em que o documento vale. |
| Sem repositório | Escolha o repositório em que o documento vale. |
| Sem arquivo | Escolha um arquivo para enviar. |
| Arquivo vazio | O arquivo está vazio. Envie um arquivo com texto. |
| Arquivo ilegível | Não foi possível ler o arquivo. Confira se ele não está corrompido ou protegido por senha. |
| Falha na indexação | Não foi possível indexar o documento. Envie o arquivo de novo. |
| Histórico | Histórico de {título}; {arquivo} · {tamanho} · enviada por {nome} em {data}; selo "Em uso na busca" |
| Nova versão | Enviar nova versão de {título}; campo Arquivo; "PDF ou Markdown, até 20 MB. O formato pode ser diferente do da versão anterior."; "A versão atual continua respondendo às buscas até a nova ser indexada. Título, tipo e escopo do documento não mudam." |
| Documento arquivado | Este documento foi arquivado e não recebe novas versões. |
| Confirmação de arquivar | Arquivar {título}? O documento sai desta lista e da busca. As regras sugeridas a partir dele que ainda não foram decididas são recusadas; as regras já aprovadas continuam valendo. Não é possível desfazer. |
| Avisos de sucesso | Documento enviado. A indexação começa em instantes. · Nova versão enviada. · Documento arquivado. |
| Busca indisponível (API, 503) | A busca está indisponível no momento. Tente de novo em instantes. |
| Tela Regras, origem da sugerida | Sugerida a partir de {título} · versão {n}. |

Textos acrescentados na revisão independente (2026-12-08), no molde dos aprovados na feature 005:

| Onde | Texto |
|---|---|
| Autor sem conta (linha do documento e histórico) | Usuário removido |
| Total com um documento | 1 documento |
| Envio restrito a vários projetos | Você envia documentos dos projetos {projetos} e dos repositórios deles. Os documentos da empresa aparecem só para leitura. |
| Escopo tenant com projeto ou repositório (API, 400) | Documento de escopo tenant não leva projeto nem repositório. |
| Falha inesperada no envio (console: API inalcançável, 502, ou resposta sem corpo legível) | Erro inesperado. Tente de novo em instantes. |

## Decisões registradas

- Q13: Voyage AI `voyage-3.5`, 1024 dimensões.
- Q7: após a indexação, o worker pede à Claude API regras candidatas e as grava como `suggested` (aprovação na feature 005). Só para documentos dos tipos compliance, business_rules, architecture e code_guide.
- Limite de 20 MB por arquivo.
- Chunking por seção/título, ~800 tokens, sobreposição de 100.
- Sem OCR no MVP.
- Toda chamada à Voyage e à Claude API grava `ai_usage_records`.
- Deixado pronto pela 005 (2026-12-06): `rulesRepo.insertSuggestedRule` grava a regra `suggested` com `source_document_version_id` (coluna ainda **sem FK**: a 006 cria a tabela de versões de documento e acrescenta a FK). A aba Sugeridas pela IA mostra "Sugerida a partir de um documento da Base de conhecimento."; o nome e a versão do documento entram em `Rule` e nessa linha com a 006. `packages/ai` já tem a fábrica (`createAiClients`, `AI_PROVIDER=fake` só em teste), `redactSecrets` e o registro de consumo (`aiUsageRepo`), e o worker já lê `ANTHROPIC_API_KEY` e `ANTHROPIC_MODEL`.
- Respostas às perguntas da leitura para o plano (Luigi, 2026-12-07: recomendações aceitas):
  - Q1, mockup: `design/telas/base-de-conhecimento.html` é criado e aprovado numa tarefa `[aprovação]` no início da fase de frontend, como nas features 004 e 005.
  - Q2, busca síncrona: a API gera o embedding da consulta. O cliente da Voyage fica em `packages/ai` e a API o usa por `@issue-pilot/knowledge`; `VOYAGE_API_KEY` passa a existir também na API. A chave da Claude API continua só no worker. A regra de lint e a armadilha do `AGENTS.md` são ajustadas.
  - Q3, quem lê: documento de escopo `tenant` é lido por qualquer usuário do tenant; de projeto ou repositório, por quem enxerga o projeto. Busca sem `repositoryId` devolve só documentos de escopo `tenant`; `repositoryId` de repositório que o usuário não enxerga dá 404. `knowledge.upload` restrito a um projeto só envia, versiona e arquiva documentos desse projeto e dos repositórios dele.
  - Q4, escopos: a tela oferece os três escopos (empresa, projeto, repositório). Desvincular um repositório arquiva os documentos de escopo `repository` dele na mesma transação, com evento. Documento de projeto arquivado continua na busca, como as regras.
  - Q5, versão × busca: a busca usa a versão `indexed` mais recente do documento; a versão anterior continua respondendo até a nova ficar `indexed`, e também se a nova falhar. Enviar nova versão com a anterior ainda na fila é aceito.
  - Q6, regras sugeridas: (a) cada versão indexada gera sugestões, pulando títulos que já existem como regra vinda do mesmo documento, em qualquer status; (b) arquivar o documento recusa as sugeridas pendentes dele; (c) a sugerida herda o escopo do documento, categoria e severidade vêm da IA, com teto de 10 sugestões por versão; (d) falha na sugestão deixa o documento "Indexado" e só registra o consumo.
  - Q7, status: logo após o envio o documento aparece "Na fila" ou "Indexando"; a tela se atualiza sozinha enquanto houver documento na fila ou indexando.
  - Q8, título: nasce do nome do arquivo e pode ser editado no envio; a nova versão pode ter formato diferente da anterior.
- Decisões da execução (2026-12-07; detalhes no Registro de `tasks.md`):
  - embeddings na API pela exceção do ADR-0009 (`@issue-pilot/knowledge` → `@issue-pilot/ai/embeddings`); a Claude API continua só no worker;
  - FK `rules.source_document_version_id` criada como `NOT VALID` (há sugeridas de teste anteriores sem documento);
  - ao indexar uma versão, os trechos das versões anteriores são apagados; versão mais antiga que termina depois de uma mais nova fica "Indexado" sem trechos e não rebaixa `indexed_version`;
  - chunking por caracteres (3.200 de alvo, 400 de sobreposição, 4.000 no máximo); Markdown dividido nos títulos, PDF por página e linha;
  - extração de PDF com `unpdf` 1.9.1 (a 3.0.0 pede Node 24; o projeto roda em Node 22);
  - `title` é opcional no envio (ausente, vale o nome do arquivo); a busca responde 503 `SERVICE_UNAVAILABLE` quando o serviço de embeddings falha;
  - o conteúdo dos trechos passa pela varredura de segredos antes de ser gravado e enviado à Voyage; a consulta da busca também;
  - sugestão de regras: versão que já não é a indexada do documento é pulada; falha sem resposta do modelo não encerra a versão (a varredura `knowledge.ingestion.sweep`, a cada 10 minutos, tenta de novo);
  - o envio pelo console passa pelo Route Handler `/base-de-conhecimento/upload`, e o proxy do Next aceita corpo de até 22 MB (`proxyClientMaxBodySize`);
  - a tela não tem campo de busca: a busca é a ferramenta `search_knowledge` do plugin (feature 007);
  - quem só lê não vê ações; quem envia em algum escopo vê o histórico de todos os documentos e as demais ações só nos que gerencia;
  - o menu do console passou a quebrar em linhas em tela estreita (valia para todas as telas: a página ganhava rolagem horizontal).
- Decisões da revisão independente (2026-12-08; detalhes no Registro de `tasks.md`):
  - falha ao gravar os trechos é passageira, como a dos embeddings: a versão volta para a fila e, na última tentativa, fica "Falhou" com o texto genérico (nunca presa em `processing`); a extração tira caracteres de controle, como o NUL que o PDF.js pode devolver;
  - a varredura só reenfileira a sugestão de regras de versão indexada há mais de 15 minutos, e não reenfileira a ingestão de documento arquivado; o worker não assume versão de documento arquivado nem gera embeddings de versão que já nasceu superada (migração `0010_knowledge_sweep_grace`);
  - a confirmação de arquivar é um `alertdialog`, quem só lê não vê a nota da atualização automática, e o aviso de envio restrito lista só os projetos ativos (em projeto arquivado não se envia documento novo; os documentos que já existem nele continuam geridos, como as regras).
- Decisões da segunda revisão independente (2026-12-08; detalhes no Registro de `tasks.md`):
  - arquivar × sugestão de regras: a gravação das sugeridas trava a linha do documento (`share`) antes de reler o status. Um arquivamento em andamento termina antes (e a sugestão é pulada); um que comece depois espera a gravação e recusa as sugeridas recém-criadas. Sem a trava, sugeridas podiam ficar pendentes num documento arquivado;
  - o texto enviado à Claude API na sugestão de regras sai sem as repetições do chunking (título repetido e sobreposição entre pedaços da mesma seção);
  - "em projeto arquivado não se envia documento novo" vale para a tela, que não oferece o projeto arquivado no envio; a API aceita, como nas regras (feature 005);
  - limite conhecido da busca: o índice HNSW é um só para todos os tenants e o RLS filtra depois; a varredura iterativa do pgvector para em `hnsw.max_scan_tuples` (20 mil por padrão). Com dezenas de milhares de trechos de outros tenants mais próximos da consulta, um tenant pequeno pode receber menos que `limit` trechos. Medir junto do p95 de 800 ms no roteiro da T46; se aparecer, ajustar o parâmetro ou particionar o índice;
  - custo conhecido, fora do escopo da 006: cada busca é uma chamada paga de embeddings, sem limite de frequência (pergunta em aberto na 007, que expõe a busca no plugin); não há teto de trechos por documento (um PDF de 20 MB só de texto vira milhares de trechos, uns 5 milhões de tokens de embedding na ingestão);
  - `nextIngestionStatus`, `ingestionOutcomeSource` e `documentAppliesToRepository` saíram do domínio: nada fora dos testes os usava. O ciclo da versão é gravado por atualizações condicionais em `packages/db`, que não depende do domínio.
- Decisões da terceira revisão independente (2026-12-08; detalhes no Registro de `tasks.md`):
  - a varredura de segredos roda no texto inteiro, antes de dividir em trechos (e de novo em cada trecho): a sobreposição repetia o fim do trecho anterior a partir do texto cru, e a cauda de uma chave privada (sem a linha BEGIN) passava pela varredura por trecho e ia para a Voyage, o banco, a busca e a Claude API;
  - Markdown só com títulos (nenhum trecho a indexar) fica "Falhou" com "O arquivo está vazio. Envie um arquivo com texto."; antes ficava "Indexado" sem trechos e tirava a versão anterior da busca;
  - teto de 5 vezes que o worker assume a mesma versão (`knowledge_document_versions.ingestion_attempts`, migração `0011_knowledge_ingestion_attempts`): acima dele a versão fica "Falhou" com o texto genérico, sem ser processada de novo. Uma versão que derruba o worker no meio era retomada pela varredura a cada 15 minutos, sem fim;
  - a resposta da Voyage com vetores de tamanho diferente do pedido conta como fora do formato; o consumo de uma resposta cobrada e inutilizável na busca também é gravado em `ai_usage_records`;
  - a dica "Versão atual" no número da versão saiu da tela (não estava na spec nem no mockup);
  - testes: o worker do e2e sobe sem os jobs agendados (`WORKER_SCHEDULERS=off`, só com `NODE_ENV=test`), porque as varreduras olham qualquer tenant do banco local e ele roda com fornecedores fake; a limpeza dos testes passou a respeitar outra execução em andamento.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
