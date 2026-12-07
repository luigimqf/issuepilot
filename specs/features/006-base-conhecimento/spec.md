# Feature 006 — Base de conhecimento (RAG básico)

- **Requisitos do PRD:** RF-010
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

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
    Então vejo o documento com status "Indexando"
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

- **Telas/mockups:** `design/telas/base-de-conhecimento.html` (a criar)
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

## Decisões registradas

- Q13: Voyage AI `voyage-3.5`, 1024 dimensões.
- Q7: após a indexação, o worker pede à Claude API regras candidatas e as grava como `suggested` (aprovação na feature 005). Só para documentos dos tipos compliance, business_rules, architecture e code_guide.
- Limite de 20 MB por arquivo.
- Chunking por seção/título, ~800 tokens, sobreposição de 100.
- Sem OCR no MVP.
- Toda chamada à Voyage e à Claude API grava `ai_usage_records`.
- Deixado pronto pela 005 (2026-12-06): `rulesRepo.insertSuggestedRule` grava a regra `suggested` com `source_document_version_id` (coluna ainda **sem FK**: a 006 cria a tabela de versões de documento e acrescenta a FK). A aba Sugeridas pela IA mostra "Sugerida a partir de um documento da Base de conhecimento."; o nome e a versão do documento entram em `Rule` e nessa linha com a 006. `packages/ai` já tem a fábrica (`createAiClients`, `AI_PROVIDER=fake` só em teste), `redactSecrets` e o registro de consumo (`aiUsageRepo`), e o worker já lê `ANTHROPIC_API_KEY` e `ANTHROPIC_MODEL`.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
