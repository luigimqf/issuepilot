# Feature 008 — Saúde da configuração, `/issue-pilot:doc` e onboarding guiado

- **Requisitos do PRD:** RF-012, RF-013
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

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

- **Telas/mockups:** `design/telas/saude-da-configuracao.html`, `design/telas/onboarding.html` (a criar)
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

## Decisões registradas

- D11: template único de `CLAUDE.md` com as 6 seções obrigatórias da feature 003.
- Checagens bloqueantes: login, tenant ativo, repositório vinculado, Jira e GitHub conectados, `CLAUDE.md` presente com as 6 seções, comando de teste definido, plugin ≥ `PLUGIN_MIN_VERSION` (variável de ambiente da API). Todas as outras são avisos.
- Conflitos `CLAUDE.md` × regra e regra × regra vêm de `consistency_findings` (worker, ADR-0007) e são avisos.
- Deixado pronto pela 005 (2026-12-06): `consistency_findings` já tem as colunas dos dois tipos de achado (`rule_rule`, gravado pela 005, e o de `CLAUDE.md` × regra, que a 008 grava); `consistencyFindingsRepo.listOpenFindingsForRules` lê os achados abertos e a tela de Regras já os mostra. A checagem regra × regra roda no worker (`rules.consistency.check` e a varredura diária); nenhuma checagem de saúde foi implementada na 005.
- Deixado pronto pela 006 (2026-12-07): `GET /knowledge/documents?ingestionStatus=` lista os documentos pela situação da versão atual (`pending`, `processing`, `indexed`, `failed`), com `indexedVersion` e o motivo da falha em `versions[].ingestionError`. Nenhuma checagem de saúde sobre a base de conhecimento foi implementada na 006.
- Deixado pronto pela 007 (2026-12-08): login do CLI e verificação comum a toda ferramenta em `apps/mcp-server/src/session.ts` (logado, tenant ativo, `pipeline.execute` no projeto do repositório), com os textos da spec. O vínculo do repositório local vem de `GET /repositories/resolve` (404 = não vinculado) e a versão do plugin vai em `pluginVersion` no login (`cli_tokens.plugin_version`). Para as checagens "autenticação e vínculo" e "ambiente do plugin" do `/issue-pilot:doc`: a ferramenta nova é registrada em `apps/mcp-server/src/tools/` e o comando em `plugin/commands/`. `PLUGIN_MIN_VERSION` existe no `.env.example`, mas nada o lê ainda.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
