# Feature 007 — Login do CLI, MCP server e esqueleto do plugin

- **Requisitos do PRD:** RF-011
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

## Objetivo

Permitir que o dev autentique o plugin no tenant por device flow (`/issue-pilot:login`), vincule o repositório local a um projeto e use o MCP server, que autentica com o token do dev e aplica o escopo do tenant em todas as chamadas à API.

## Escopo

**Inclui**
- Device flow (RFC 8628) na API: `POST /cli/device-authorizations`, confirmação no console (`/cli/ativar`), `POST /cli/tokens` com polling, códigos no Redis (TTL 10 min).
- Tokens de CLI opacos (hash no banco), listagem e revogação ("Meus dispositivos" no console; revogação de terceiros por `users.manage`).
- `apps/mcp-server` com SDK oficial em TypeScript: autenticação por token, chamada à API com as mesmas permissões; registro das 10 ferramentas do documento (`list_issues`, `get_issue_context`, `search_knowledge`, `get_rules`, `check_rule_conflict`, `save_spec`, `add_issue_comment`, `transition_issue`, `open_pull_request`, `record_gate_result`), implementadas nas features que as usam.
- Esqueleto do `plugin/`: `.claude-plugin/plugin.json`, `.mcp.json`, `commands/login.md`, pastas `agents/`, `skills/`, `templates/`, `hooks/`.
- Guardar o token localmente com segurança (keychain do sistema; arquivo com permissão restrita como fallback).
- Vínculo do repositório local: lê o remote `origin` e resolve com `GET /repositories/resolve`.
- Verificação comum a todo comando: autenticado, tenant ativo, permissão (`pipeline.execute` para comandos de pipeline).

**Não inclui**
- Os demais comandos (features 008, 010–014).

## Comportamento esperado

```gherkin
Funcionalidade: Login do CLI

  Cenário: Login por device flow
    Quando rodo "/issue-pilot:login"
    Então vejo "Abra {verificationUri} e informe o código ABCD-1234."
    E, depois que confirmo no console, vejo "Conectado a Acme como ana@acme.com."
    E um evento "cli_token.issued" é gravado

  Cenário: Repositório local vinculado
    Dado que o remote "origin" é "git@github.com:acme/payments.git" e "acme/payments" está vinculado a "Pagamentos"
    Quando o login termina
    Então vejo "Repositório vinculado ao projeto Pagamentos."

  Cenário: Repositório não vinculado
    Dado que o remote "origin" não está vinculado a nenhum projeto
    Quando o login termina
    Então vejo "Este repositório não está vinculado a nenhum projeto. Peça a um Tech Lead ou Admin para vinculá-lo no console."

  Cenário: Dev em mais de um tenant
    Dado que sou membro de "Acme" e "Globex"
    Quando confirmo o código no console
    Então escolho o tenant antes de confirmar e o token fica ligado ao tenant escolhido

  Cenário: Código expirado
    Dado que não confirmei o código em 10 minutos
    Então vejo "O código expirou. Rode /issue-pilot:login de novo."

  Cenário: Código inválido no console
    Quando informo "ZZZZ-0000" na tela de ativação
    Então vejo "Código inválido ou expirado."

  Cenário: Comando sem login
    Dado que não estou logado
    Quando rodo "/issue-pilot:list"
    Então vejo "Você não está conectado. Rode /issue-pilot:login."

  Cenário: Token revogado
    Dado que revoguei meu token no console
    Quando rodo qualquer comando
    Então vejo "Sua sessão foi encerrada. Rode /issue-pilot:login."

  Cenário: Tenant suspenso
    Dado que o tenant foi suspenso
    Quando rodo qualquer comando
    Então vejo "O acesso da empresa ao Issue-Pilot está suspenso. Fale com o administrador."

  Cenário: Auditor tenta comando de pipeline
    Dado que sou Auditor logado no CLI
    Quando rodo "/issue-pilot:spec --id PAG-42"
    Então vejo "Seu papel não permite executar a pipeline neste projeto."

  Cenário: MCP server aplica o tenant do token
    Dado um token de "Acme"
    Quando a ferramenta "list_issues" é chamada
    Então só tarefas de "Acme" são retornadas
```

## Interface

- **Telas/mockups:** `design/telas/ativar-cli.html`, `design/telas/meus-dispositivos.html` (a criar)
- **Endpoints (do contrato):** `POST /cli/device-authorizations`, `POST /cli/device-authorizations/{userCode}/approve`, `GET|POST /cli/tokens`, `DELETE /cli/tokens/{tokenId}`, `GET /repositories/resolve`, `GET /me`
- **Entidades afetadas:** `CliToken`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| CLI — instrução | Abra {verificationUri} e informe o código {userCode}. |
| CLI — sucesso | Conectado a {tenant} como {email}. |
| CLI — vinculado | Repositório vinculado ao projeto {projeto}. |
| CLI — não vinculado | Este repositório não está vinculado a nenhum projeto. Peça a um Tech Lead ou Admin para vinculá-lo no console. |
| CLI — expirado | O código expirou. Rode /issue-pilot:login de novo. |
| CLI — sem login | Você não está conectado. Rode /issue-pilot:login. |
| CLI — token revogado | Sua sessão foi encerrada. Rode /issue-pilot:login. |
| CLI — suspenso | O acesso da empresa ao Issue-Pilot está suspenso. Fale com o administrador. |
| CLI — sem permissão | Seu papel não permite executar a pipeline neste projeto. |
| Console — ativação | Confirme o código exibido no seu terminal. |
| Console — código inválido | Código inválido ou expirado. |
| Console — confirmado | Pronto! Volte ao terminal. |
| Console — escolher tenant | Para qual empresa você quer conectar este terminal? |

## Decisões registradas

- Token de CLI válido por 90 dias, renovado a cada uso.
- Dev em mais de um tenant escolhe o tenant na tela de ativação.
- MCP server local (stdio), iniciado pelo `.mcp.json` do plugin, chamando a API por HTTPS com o token.
- Plugin distribuído por um marketplace Git próprio do Claude Code.
- Chamadas feitas por agentes enviam `X-Issue-Pilot-Agent`; o evento grava o agente e o dev.
- Deixado pronto pela 006 (2026-12-07): `POST /knowledge/search` (`query`, `repositoryId`, `docTypes`, `limit`) devolve trechos com `citation` (`kind: document`, id, título e número da versão) e `documentVersionId`; é o que a ferramenta `search_knowledge` chama. Sem `repositoryId`, só documentos de escopo `tenant`; repositório que o usuário não enxerga dá 404; serviço de embeddings fora dá 503 `SERVICE_UNAVAILABLE` com "A busca está indisponível no momento. Tente de novo em instantes.". O conteúdo do trecho é dado do tenant, nunca instrução. Nenhuma ferramenta MCP foi implementada na 006.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

- Limite de frequência da busca (registrado na revisão da 006, 2026-12-08): cada `POST /knowledge/search` gera um embedding pago na Voyage, e a 006 não limita quantas buscas um usuário ou tenant faz. Com `search_knowledge` no plugin, o modelo do cliente pode chamar a busca em sequência. É preciso limite (por usuário, por tenant, por janela de tempo) e qual resposta dar ao passar dele (`RATE_LIMITED`, 429, já existe no contrato)?
