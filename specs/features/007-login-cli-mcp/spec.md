# Feature 007 — Login do CLI, MCP server e esqueleto do plugin

- **Requisitos do PRD:** RF-011
- **Status:** implementada; roteiro manual com a WorkOS real e o Claude Code feito em 2026-12-08 (T42)
- **Aprovada por / em:** Luigi, 2026-12-08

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

- **Telas/mockups:** `design/telas/ativar-cli.html`, `design/telas/meus-dispositivos.html` e os estados "Dispositivos" de `design/telas/usuarios-e-papeis.html` (aprovados em 2026-12-08)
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
| CLI — token vencido | Sua sessão expirou. Rode /issue-pilot:login. |
| CLI — ferramenta de outra versão | Esta ferramenta ainda não está disponível nesta versão do plugin. |
| API — limite da busca | Muitas buscas em pouco tempo. Tente de novo em instantes. |
| CLI — suspenso | O acesso da empresa ao Issue-Pilot está suspenso. Fale com o administrador. |
| CLI — sem permissão | Seu papel não permite executar a pipeline neste projeto. |
| Console — ativação | Confirme o código exibido no seu terminal. |
| Console — código inválido | Código inválido ou expirado. |
| Console — confirmado | Pronto! Volte ao terminal. |
| Console — escolher tenant | Para qual empresa você quer conectar este terminal? |
| CLI — aguardando | Aguardando a confirmação no console. |
| CLI — sem login em andamento | Nenhum login em andamento. Rode /issue-pilot:login. |
| CLI — API fora do ar | Não foi possível falar com o Issue-Pilot. Confira a conexão e tente de novo. |
| CLI — erro inesperado | Erro inesperado no plugin. Tente de novo. |
| CLI — sem regras | Nenhuma regra ativa. |
| CLI — busca sem resultado | Nenhum trecho encontrado. |
| Ativar — título | Ativar o terminal |
| Ativar — campo e ajuda | Código · São 8 letras e números, no formato ABCD-1234. |
| Ativar — botões | Continuar · Cancelar · Confirmar · Informar outro código |
| Ativar — resumo | Código · Computador · Versão do plugin · Empresa |
| Ativar — empresa da sessão | empresa em que você está agora |
| Ativar — aviso | Só confirme se foi você quem rodou /issue-pilot:login neste computador. Quem confirma dá ao terminal o mesmo acesso que você tem no Issue-Pilot. |
| Ativar — depois de confirmar | Você pode fechar esta aba. Para desconectar este computador depois, abra Meus dispositivos. |
| Ativar — já confirmado | Este código já foi confirmado. · Se não foi você, rode /issue-pilot:login de novo no terminal para gerar outro código. |
| Ativar — empresa não permitida | Você não pode conectar este terminal a essa empresa. |
| Meus dispositivos — título e menu | Meus dispositivos |
| Meus dispositivos — apoio | Computadores conectados à sua conta pelo /issue-pilot:login no Claude Code. Revogue um dispositivo que você não usa mais ou não reconhece. |
| Meus dispositivos — colunas | Dispositivo · Conectado em · Último uso · Expira em |
| Meus dispositivos — sem uso | Nunca usado |
| Meus dispositivos — vazio | Nenhum dispositivo conectado. · Rode /issue-pilot:login no Claude Code para conectar um computador. |
| Meus dispositivos — revogar | Revogar dispositivo · O computador {rótulo} vai precisar rodar /issue-pilot:login de novo para usar o Issue-Pilot. Deseja continuar? · Cancelar · Revogar |
| Meus dispositivos — revogado | Dispositivo revogado. |
| Meus dispositivos — erro | Não foi possível revogar o dispositivo. Tente de novo. |
| Usuários e papéis — ação | Dispositivos |
| Usuários e papéis — diálogo | Dispositivos de {nome} · Computadores que {nome} conectou pelo /issue-pilot:login. · Fechar |
| Usuários e papéis — confirmar | Revogar {rótulo}? {nome} vai precisar rodar /issue-pilot:login de novo neste computador. |

## Decisões registradas

- Token de CLI válido por 90 dias, renovado a cada uso.
- Dev em mais de um tenant escolhe o tenant na tela de ativação.
- MCP server local (stdio), iniciado pelo `.mcp.json` do plugin, chamando a API por HTTPS com o token.
- Plugin distribuído por um marketplace Git próprio do Claude Code.
- Chamadas feitas por agentes enviam `X-Issue-Pilot-Agent`; o evento grava o agente e o dev.
- Deixado pronto pela 006 (2026-12-07): `POST /knowledge/search` (`query`, `repositoryId`, `docTypes`, `limit`) devolve trechos com `citation` (`kind: document`, id, título e número da versão) e `documentVersionId`; é o que a ferramenta `search_knowledge` chama. Sem `repositoryId`, só documentos de escopo `tenant`; repositório que o usuário não enxerga dá 404; serviço de embeddings fora dá 503 `SERVICE_UNAVAILABLE` com "A busca está indisponível no momento. Tente de novo em instantes.". O conteúdo do trecho é dado do tenant, nunca instrução. Nenhuma ferramenta MCP foi implementada na 006.
- Aprovadas com o plano (Luigi, 2026-12-08; propostas P1 a P9 do `plan.md`):
  - mockups: `ativar-cli.html`, `meus-dispositivos.html` e a alteração de `usuarios-e-papeis.html` são a primeira tarefa do frontend, aprovados antes da implementação;
  - dev em mais de um tenant: `approve` recebe `tenantId` opcional (padrão: o tenant da sessão); a API só aceita tenant ativo em que o mesmo usuário WorkOS tem `User` ativo, conferido no banco. Empresa em que o dev foi convidado e nunca entrou não aparece na lista;
  - revogação de terceiros: `GET /cli/tokens?userId=` (exige `users.manage` quando não é o próprio) e ação "Dispositivos" na tela Usuários e papéis;
  - limites: `interval` de 5 s mantido; 10 req/min por IP para iniciar o device flow e para consultas com `deviceCode` desconhecido; código válido limitado por `SLOW_DOWN`; 10 confirmações por minuto por usuário; 600 req/min por token, nesta feature;
  - busca: 30 buscas por minuto por usuário em `POST /knowledge/search`; acima disso, 429 `RATE_LIMITED` com "Muitas buscas em pouco tempo. Tente de novo em instantes."; sem limite por tenant no MVP;
  - erros: códigos `TOKEN_REVOKED` (401), `TOKEN_EXPIRED` (401) e `TENANT_SUSPENDED` (403, também para a sessão do console). A mensagem da API para tenant suspenso continua a da 001; o MCP server escolhe o texto do CLI pelo código. Usuário desativado tem os tokens revogados e vê o texto de token revogado;
  - ferramentas: a verificação comum roda no MCP server antes de qualquer ferramenta. `search_knowledge` e `get_rules` são implementadas aqui; as outras oito ficam registradas e respondem "Esta ferramenta ainda não está disponível nesta versão do plugin.". Os cenários "Comando sem login" e "Auditor tenta comando de pipeline" são testados pela ferramenta que o comando chamaria (`list_issues`, `save_spec`); o exemplo de "MCP server aplica o tenant do token" com `list_issues` fica pendente para a 010 (`@depende-010`), e o isolamento é testado aqui com `get_rules` e `search_knowledge`;
  - login: duas ferramentas MCP além das dez, `login_start` e `login_wait`;
  - auditoria: evento `cli_token.revoked` com `reason` (`self`, `admin`, `user_deactivated`), um por token;
  - renovação do token: gravada no máximo uma vez por hora por token;
  - ADR-0010: MCP server empacotado dentro do plugin; token no cofre do sistema por comando do SO, com arquivo de permissão restrita como fallback. A 007 entrega o plugin carregável por pasta local; o repositório do marketplace fica para o lançamento;
  - fora desta feature: `/issue-pilot:logout`, limpeza de tokens vencidos e gravação do vínculo do repositório em disco.
- Decididas na execução (2026-12-08):
  - o código de tenant suspenso passou a `TENANT_SUSPENDED` também na sessão do console; o cenário de RF-026 e a decisão da 001 foram atualizados;
  - `CLI_DEVICE_POLL_INTERVAL_SECONDS` (padrão 5) é o `interval` do device flow; código já confirmado responde 410 com code `EXPIRED_TOKEN`; a troca consome o código antes de gravar o token; usuário desativado ou tenant suspenso entre a confirmação e a troca não recebe token;
  - IP do cliente para o limite por IP: `TRUST_PROXY_HOPS` (0 direto na API; 1 atrás do ALB ou do Caddy do compose);
  - o limite da busca conta só requisições válidas; o limitador deixa passar e loga se o Redis estiver fora;
  - `GET /repositories/resolve` só reconhece `github.com`; projeto que o usuário não enxerga responde 404, igual a não vinculado;
  - o payload de `cli_token.issued` e `cli_token.revoked` leva o id do token e o `userId` do dono; com `X-Issue-Pilot-Agent`, o ator do evento é o agente em nome do dev;
  - MCP server: `MCP_API_URL` fora da própria máquina só com HTTPS; o token guardado só é usado na API em que foi emitido; token inválido, revogado ou vencido sai do cofre; credencial embutida no remote do Git não é enviada à API; regras e trechos saem em bloco delimitado, como dado;
  - `get_rules` sem repositório vinculado devolve só as regras ativas de escopo `tenant`;
  - cofre do token: Keychain no macOS e Secret Service no Linux (comandos montados e testados com executor simulado, não em máquina real); no Windows, arquivo cifrado pelo DPAPI do usuário (testado de verdade); sem cofre, arquivo `0600`;
  - no diálogo "Dispositivos" de Usuários e papéis, "Dispositivo revogado." aparece dentro do diálogo (com ele aberto, o resto da página fica fora da árvore de acessibilidade);
  - quem abre `/cli/ativar?code=` sem sessão volta à tela com o código depois do login (`/login?codigo=`; só o código validado viaja pelo login).
- Decididas na revisão independente (2026-12-08):
  - `login_wait` guarda entre as chamadas quando a próxima consulta pode sair (a chamada seguinte não consulta antes do `interval`); cada `SLOW_DOWN` soma 5 s ao intervalo, até 30 s; cada chamada dura o tempo pedido, nunca volta na hora;
  - o MCP server guarda `/me` e o vínculo do repositório por 1 minuto: papel trocado ou repositório vinculado no console aparece sem reiniciar o Claude Code;
  - se o vínculo não puder ser conferido logo depois do login, o login vale do mesmo jeito: a segunda linha mostra o motivo (o texto do erro), no lugar da linha do vínculo;
  - `X-Issue-Pilot-Agent` só vale com token de CLI; com a sessão do console é ignorado e o ator do evento é o usuário;
  - `deviceCode` em `POST /cli/tokens` tem de 1 a 128 caracteres;
  - `get_rules` lê todas as páginas, sem teto.
- Limites conhecidos: tokens vencidos ficam na tabela; não há `/issue-pilot:logout`; o texto das regras servido por `get_rules` não passa por varredura de segredos; o plugin só é carregado por pasta local (`claude --plugin-dir ./plugin`) até o marketplace existir; o `.mcp.json` usa `http://localhost:3000/api` quando `MCP_API_URL` não está definida, e o padrão precisa passar a ser a API de produção (por `API_URL` na geração do plugin, nunca o domínio fixo no código) antes de publicar no marketplace.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma (as nove de 2026-12-08 foram fechadas com o plano; ver "Decisões registradas").
