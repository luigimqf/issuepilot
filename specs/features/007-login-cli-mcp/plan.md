# Plano técnico — Feature 007

> Escrito pelo agente a partir de `spec.md` (prompt P4b). Revisado por você antes das tarefas.
>
> Plano e propostas P1 a P9 aprovados por Luigi em 2026-12-08; as propostas estão em "Decisões registradas" da spec.

## Resumo da abordagem

A API ganha o módulo de tokens de CLI dentro de `identity`: o device flow (RFC 8628) guarda os códigos no Redis por 10 minutos, a confirmação é feita por um usuário com sessão do console e a troca do `deviceCode` grava o token (só o hash SHA-256) em `cli_tokens`, com o evento `cli_token.issued` na mesma transação. O `AuthGuard` passa a aceitar dois tipos de credencial: a sessão do console e o token de CLI, reconhecido pelo prefixo, resolvido por função `SECURITY DEFINER` e convertido no mesmo `UserAuth` (mesmo tenant, mesmas permissões). O `apps/mcp-server` (stdio) guarda o token no cofre do sistema, faz a verificação comum antes de qualquer ferramenta (logado, tenant ativo, permissão), traduz os códigos de erro da API nos textos da spec e registra as ferramentas. O `plugin/` ganha o manifesto, o `.mcp.json` e o comando `login`. O console ganha a tela de ativação (`/cli/ativar`) e "Meus dispositivos".

## Propostas para as perguntas em aberto (aprovadas)

| # | Pergunta | Proposta | Efeito se aprovada |
|---|---|---|---|
| P1 | Mockups que não existem | Não bloqueia o plano: o `design/README.md` já diz que o mockup é a primeira tarefa da fase de frontend e que você aprova antes da implementação (foi assim na 006). | `ativar-cli.html`, `meus-dispositivos.html` e a alteração de `usuarios-e-papeis.html` são tarefas com parada para aprovação |
| P2 | Dev em mais de um tenant | `approve` recebe `tenantId` opcional (padrão: o tenant da sessão). A API só aceita tenant ativo em que o mesmo usuário WorkOS tem `User` ativo, conferido no nosso banco por função `SECURITY DEFINER` (sem chamada à WorkOS e sem troca de organização na sessão). A tela lista essas empresas; com uma só, não pergunta. | Rota nova `GET /cli/device-authorizations/{userCode}`; corpo em `approve`; função `list_tenants_for_workos_user`. Limite conhecido: empresa em que o dev foi convidado e nunca entrou não aparece (o `User` só nasce no primeiro acesso) |
| P3 | Revogação de terceiros | `GET /cli/tokens?userId=` (exige `users.manage` quando o `userId` não é o próprio). Na tela Usuários e papéis, a linha do usuário ganha a ação "Dispositivos", que abre a lista com "Revogar". | Parâmetro novo no contrato; mockup `usuarios-e-papeis.html` alterado |
| P4 | Limite do device flow | Mantém `interval: 5`. Os 10 req/min por IP valem para **iniciar** o fluxo e para consultas com `deviceCode` desconhecido; a consulta de um código válido é limitada pelo próprio código (menos de 5 s desde a última → `SLOW_DOWN`). A confirmação no console tem 10 tentativas por minuto por usuário (adivinhação de código). Os 600 req/min por token entram na 007, no `AuthGuard`. | Texto de `requisitos-nao-funcionais.md` ajustado; limitador no Redis |
| P5 | Limite da busca (herdada da 006) | 30 buscas por minuto por usuário em `POST /knowledge/search`; acima disso, 429 `RATE_LIMITED` com "Muitas buscas em pouco tempo. Tente de novo em instantes.". Sem limite por tenant no MVP. | 429 na rota; variável `KNOWLEDGE_SEARCH_RATE_LIMIT_PER_USER_PER_MINUTE` |
| P6 | Erros que o CLI precisa distinguir | Códigos novos: `TOKEN_REVOKED` (401), `TOKEN_EXPIRED` (401) e `TENANT_SUSPENDED` (403, também para a sessão do console, no lugar do `FORBIDDEN` de hoje). A mensagem da API para tenant suspenso continua a da 001; o MCP server escolhe o texto do CLI pelo código. Texto novo, CLI, token vencido: "Sua sessão expirou. Rode /issue-pilot:login." Usuário desativado tem os tokens revogados, então vê o texto de token revogado. | Três códigos no contrato; um texto novo na tabela da spec |
| P7 | Cenários com comandos de outras features | A verificação comum fica no MCP server e roda antes de **qualquer** ferramenta. Na 007, `search_knowledge` e `get_rules` são implementadas (as rotas existem); as outras oito são registradas com o esquema de entrada e, passada a verificação, respondem "Esta ferramenta ainda não está disponível nesta versão do plugin.". Os cenários são testados chamando a ferramenta que o comando chamaria: "Comando sem login" → `list_issues` sem token; "Auditor" → `save_spec` como Auditor. "MCP server aplica o tenant do token" é testado aqui com `get_rules` e `search_knowledge`; o exemplo literal com `list_issues` fica com `@depende-010 @fixme`, como a 001 fez. | Duas ferramentas funcionando; um cenário pendente para a 010 |
| P8 | Como o login roda | Duas ferramentas MCP além das dez: `login_start` (inicia o fluxo e devolve a instrução com o código) e `login_wait` (consulta por até 45 s; devolve pendente, conectado ou expirado). O `commands/login.md` chama a primeira, mostra a instrução e repete a segunda até terminar. Não usa subcomando por Bash: a saída do Bash só aparece no fim, e o dev não veria o código. | Doze ferramentas registradas |
| P9 | Auditoria da revogação | Evento `cli_token.revoked`, com `reason`: `self`, `admin` ou `user_deactivated` (um evento por token). | Evento novo no modelo de dados |

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml`

1. **`GET /cli/device-authorizations/{userCode}` (nova, P2).** Sessão do console. Devolve `DeviceAuthorizationPreview`: `userCode`, `clientLabel`, `pluginVersion`, `expiresAt` e `tenants` (`id`, `name`, `current`). 404 para código desconhecido ou vencido; 410 para código já confirmado; 429.
2. **`POST /cli/device-authorizations/{userCode}/approve`.** Corpo opcional `{ tenantId }` (P2). Respostas novas: 400, 403 (`tenantId` fora da lista, ou chamada feita com token de CLI: só a sessão do console confirma) e 429. Descrição: 404 desconhecido ou vencido, 410 já confirmado.
3. **`POST /cli/device-authorizations`.** `clientLabel` com `minLength: 1`; `pluginVersion` com `maxLength: 32`. Descrição do limite por IP (P4).
4. **`POST /cli/tokens`.** Descrição: `SLOW_DOWN` quando a consulta chega antes do intervalo; o código é consumido na troca (segunda troca → `EXPIRED_TOKEN`); grava `cli_token.issued`.
5. **`GET /cli/tokens`.** Parâmetro `userId` (P3) e resposta 403. Devolve só tokens não revogados e não vencidos.
6. **`DELETE /cli/tokens/{tokenId}`.** Descrição: grava `cli_token.revoked`; token já revogado → 204; token de outro tenant → 404.
7. **`CliTokenIssued`.** Reescrito com as propriedades explícitas, sem `allOf` (o helper de paridade não lê `allOf`).
8. **`GET /repositories/resolve`.** Resposta 400 (URL que não é de repositório); descrição da normalização (https, `ssh://`, `git@host:dono/repo`, com ou sem `.git`, sem diferenciar maiúsculas) e do 404 (não vinculado, ou projeto que o usuário não enxerga). O nome do projeto vem de `GET /projects/{id}`, sem mudar o schema.
9. **Códigos de erro (P6).** `TOKEN_REVOKED`, `TOKEN_EXPIRED`, `TENANT_SUSPENDED` na lista de `Error.code`; descrições de `Unauthorized` e do 403 de `/me` atualizadas.
10. **`bearerAuth`.** Descrição: formato do token de CLI (prefixo `ipcli_`), validade de 90 dias renovada no uso e limite de 600 req/min por token (429 com `Retry-After`).
11. **`X-Issue-Pilot-Agent`.** Vira parâmetro de header reutilizável (`components.parameters.AgentHeader`), com os nomes do glossário; valor desconhecido → 400.
12. **`POST /knowledge/search`.** Resposta 429 (P5).
13. **`PATCH /users/{userId}`.** Descrição: a desativação grava um `cli_token.revoked` por token.

### `contracts/modelo-de-dados.md`

1. **`cli_tokens`.** Índices: `token_hash` único; `(tenant_id, user_id)`. FK composta `(tenant_id, user_id)` → `users`. Exclusão: nunca (revogação é `revoked_at`). Quem lê/escreve: o próprio usuário; `users.manage` lê e revoga os de qualquer um.
2. **Função de busca por hash.** Passa a devolver `(id, tenant_id, user_id, expires_at, revoked_at)`: sem o `id` não dá para renovar o token.
3. **Função `list_tenants_for_workos_user(workos_user_id)` (P2).** `SECURITY DEFINER`; devolve `(tenant_id, name, user_id)` dos tenants ativos em que o usuário está ativo.
4. **Renovação.** "Renovado a cada uso" é gravado no máximo uma vez por hora por token (ver Riscos).
5. **`domain_events`.** Evento `cli_token.revoked` (P9); payload de `cli_token.issued` e `cli_token.revoked`: id do token e, na revogação, `reason`. Nunca o rótulo da máquina nem o token.

### Outros documentos

- `specs/requisitos-nao-funcionais.md`: texto do limite do device flow (P4) e da busca (P5).
- `specs/features/007-login-cli-mcp/spec.md`: propostas aprovadas em "Decisões registradas"; texto novo de P6 e os textos das telas (aprovados com os mockups) na tabela.
- `packages/contracts`: `cli.ts` novo (Zod das rotas acima); `common.ts` com os três códigos; `projects.ts` com a query de `resolve`; `tests/cli-parity.test.ts`.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato | Itens acima | `contracts/openapi.yaml`, `contracts/modelo-de-dados.md`, `packages/contracts/src/{cli,common,projects,index}.ts`, `packages/contracts/tests/cli-parity.test.ts` |
| Domínio | Regras puras: `cliTokenState(token, now)` (ativo, revogado, vencido), `shouldRenewCliToken`, formato e alfabeto do `userCode` (sem caracteres ambíguos), `parseRemoteUrl` (remote → `host` + `dono/repo`), catálogo `AGENT_NAMES` (glossário), eventos `cli_token.issued`/`cli_token.revoked` | `packages/domain/src/identity/cli-tokens.ts`, `packages/domain/src/projects/remote-url.ts`, `packages/domain/src/events/*`, `packages/domain/tests/*` |
| Banco (migração) | `0012_cli_tokens`: tabela com `tenant_id`, FK composta, índices; parte manual: `ENABLE` + `FORCE ROW LEVEL SECURITY`, policy `nullif(current_setting('app.tenant_id', true), '')::uuid`, policy `security_definer_lookup` para o migrator, grants `SELECT, INSERT, UPDATE` (sem `DELETE`) ao `app_user`, funções `find_cli_token_by_hash` e `list_tenants_for_workos_user`. Down correspondente | `packages/db/src/schema/identity.ts`, `packages/db/migrations/0012_cli_tokens.sql`, `packages/db/migrations/down/0012_cli_tokens.sql` |
| Banco (repositórios) | `cliTokensRepo`: `insertToken`, `listActiveForUser`, `findById`, `revoke`, `revokeAllForUser` (devolve os ids), `touch`. No `DbClient` (fora de `withTenant`): `findCliTokenByHash`, `listTenantsForWorkosUser`. `repositoriesRepo.findByFullName` (sem diferenciar maiúsculas) | `packages/db/src/repositories/cli-tokens.ts`, `packages/db/src/client.ts`, `packages/db/src/repositories/repositories.ts`, `packages/db/src/index.ts` |
| Integrations | Nada (P2 dispensa a WorkOS) | — |
| API | Em `identity`: `CliAuthController` (as seis rotas `/cli/*`), `DeviceFlowService` (Redis: `cli:device:<hash do deviceCode>` e `cli:usercode:<código>`, TTL de `CLI_DEVICE_CODE_TTL_SECONDS`; troca atômica), `CliTokenService` (emitir, listar, revogar, com evento na mesma transação) e o gancho `onUserDeactivated`. `AuthGuard`: token com prefixo `ipcli_` → `CliTokenAuthenticator` (hash → função definer → estado → tenant suspenso → `UserAuth` com `via: "cli"` e `cliTokenId`; renovação). `IdentityResolver`: tenant suspenso vira `TENANT_SUSPENDED`. Header `X-Issue-Pilot-Agent` validado e guardado em `auth.agent`. Decorator `@ConsoleSessionOnly()` (usado em `approve`). `RateLimiter` (janela fixa no Redis) aplicado no guard (por token), no device flow (por IP e por usuário) e na busca. `ApiError` com os códigos novos e `tooManyRequests`. `GET /repositories/resolve` em `RepositoriesController` (declarada antes de `:repositoryId`) | `apps/api/src/modules/identity/{cli-auth.controller,device-flow.service,cli-token.service,cli-token-authenticator.service,identity-resolver.service,identity.module}.ts`, `apps/api/src/common/guards/{auth.guard,auth.types,decorators}.ts`, `apps/api/src/common/rate-limit/rate-limiter.ts`, `apps/api/src/common/errors/api-error.ts`, `apps/api/src/modules/projects/{repositories.controller,repositories.service}.ts`, `apps/api/src/modules/knowledge/*controller.ts`, `apps/api/src/config.ts` |
| Worker | Nada. Token vencido fica na tabela; não há limpeza nesta feature | — |
| MCP server | `config.ts` (`MCP_API_URL`, versão do plugin); `api-client.ts` (fetch com Bearer, `X-Issue-Pilot-Agent`, erro da API → código); `token-store/` (interface `TokenStore`; cofre do sistema por comando do SO; arquivo `0600` como fallback); `session.ts` (verificação comum: token → `GET /me` → permissão da classe da ferramenta); `messages.ts` (textos da spec); `git.ts` (`git remote get-url origin` por `execFile`); `repository-link.ts` (`resolve` + nome do projeto, em memória); `tools/{login,knowledge,rules,pending,registry}.ts`; entradas validadas com Zod; trechos e regras devolvidos como dado delimitado | `apps/mcp-server/src/**`, `apps/mcp-server/tests/**`, `apps/mcp-server/package.json` |
| Plugin | `.claude-plugin/plugin.json` (nome `issue-pilot`, versão `0.1.0`), `.mcp.json` (inicia o bundle do MCP server com `MCP_API_URL`), `commands/login.md`, `server/` (bundle gerado, fora do Git), `README.md` com o uso local (`claude --plugin-dir ./plugin`) | `plugin/**` |
| Web | Mockups primeiro (P1). `/cli/ativar` (lê `?code=`, mostra a máquina e, se houver mais de uma, as empresas; confirma por server action), `/meus-dispositivos` (lista e revoga os próprios tokens), ação "Dispositivos" em Usuários e papéis (P3), item "Meus dispositivos" no menu para todos os papéis. Datas em America/Sao_Paulo só na tela | `design/telas/{ativar-cli,meus-dispositivos,usuarios-e-papeis}.html`, `apps/web/app/(console)/cli/ativar/{page,activate-screen,actions}.tsx`, `apps/web/app/(console)/meus-dispositivos/{page,devices-screen,actions}.tsx`, `apps/web/app/(console)/usuarios/*`, `apps/web/lib/menu.ts`, `apps/web/components/app-shell/*` |
| Testes e2e | `pnpm test:e2e` compila também o `mcp-server`; os steps iniciam o MCP server por stdio com `MCP_API_URL` da API do e2e e o cofre em arquivo numa pasta temporária | `package.json`, `playwright.config.ts`, `tests/support/{world,mcp-client}.ts` |
| Lint | `apps/mcp-server` só importa `@issue-pilot/contracts` entre os pacotes internos (nada de `db`, `domain`, `ai`), com teste da regra | `packages/config/eslint.config.js`, `packages/config/tests/boundaries.test.ts` |
| Infra / configuração | Variáveis: `KNOWLEDGE_SEARCH_RATE_LIMIT_PER_USER_PER_MINUTE` (nova); `CLI_*`, `RATE_LIMIT_*` e `MCP_API_URL` já estão no `.env.example` e passam a ser lidas. MCP server: `ISSUE_PILOT_TOKEN_STORE` (`keychain` ou `file`) e `ISSUE_PILOT_CONFIG_DIR`. Compose: variáveis novas na `api` | `.env.example`, `docker-compose.yml`, `apps/api/src/config.ts` |

### Fronteiras de import

- `packages/domain` continua sem I/O: as regras do token recebem `now`; o hash e a geração aleatória ficam na API.
- A API não importa o Drizzle: tudo por `cliTokensRepo` e pelo `DbClient`.
- O MCP server não conhece banco nem domínio; fala só com a API.
- `apps/web` chama a API por `API_INTERNAL_URL`, como as outras telas.

### Fluxo do login

1. `login_start` → `POST /cli/device-authorizations` (rótulo = hostname, versão do plugin) → o plugin mostra "Abra {verificationUri} e informe o código {userCode}." (`verificationUri` = `APP_URL/cli/ativar`).
2. No console, `/cli/ativar` lê o código, chama `GET /cli/device-authorizations/{userCode}` e mostra a máquina e as empresas; "Confirmar" chama `approve`, que grava no Redis o tenant e o usuário escolhidos.
3. `login_wait` → `POST /cli/tokens` a cada 5 s. Na troca, a API consome o código, gera `ipcli_<32 bytes aleatórios>`, grava o hash e o evento na mesma transação e devolve o token uma única vez.
4. O MCP server guarda o token no cofre, mostra "Conectado a {tenant} como {email}." e resolve o remote `origin` (vinculado ou não vinculado).

### Fluxo de uma chamada com token de CLI

`AuthGuard` → prefixo `ipcli_` → hash → `find_cli_token_by_hash` → desconhecido (401 `UNAUTHORIZED`), revogado (401 `TOKEN_REVOKED`), vencido (401 `TOKEN_EXPIRED`) → tenant suspenso (403 `TENANT_SUSPENDED`) → limite por token → `withTenant`: tenant, usuário, permissões efetivas e renovação → `PermissionGuard`, igual ao console.

## Pendências herdadas e como são atendidas

| Origem | Pendência | Como |
|---|---|---|
| 001 (spec e T19) | Cenário "Desativar usuário revoga tokens de CLI" com `@depende-007 @fixme` | `CliTokenService` se registra em `UserLifecycleHooks.onUserDeactivated` e revoga na mesma transação; o cenário perde as tags e ganha os steps |
| 001 (`auth.types.ts`) | `UserAuth` previsto para o token de CLI | `via` e `cliTokenId` no `UserAuth`; o resto da API não muda |
| 001 (RF-001, "RLS em todas as tabelas de negócio") | Tabela nova entra no cenário e no teste de isolamento | `cli_tokens` no exemplo do `.feature` e em `BUSINESS_TABLES` de `isolation.test.ts` |
| 001 (contrato) | `PATCH /users/{id}`: "Desativar revoga todos os tokens de CLI" | Mesmo gancho; evento por token (P9) |
| 005 (plano) | Ferramenta `get_rules`; `GET /rules?effectiveForRepositoryId=` pronto | Implementada aqui (P7), com o repositório resolvido pelo remote |
| 006 (spec, plano e nota "Deixado pronto") | Ferramenta `search_knowledge` sobre `POST /knowledge/search`; 503 com texto próprio; trecho é dado | Implementada aqui (P7); o 503 e o 429 chegam ao dev com a mensagem da API |
| 006 (revisão) | Busca sem limite de frequência | P5 |
| ADR-0005 | Token opaco, só hash, ligado a (tenant, usuário), revogável | Tabela, guard e telas acima |
| `requisitos-nao-funcionais.md` | 600 req/min por token; limite no device flow; auditoria de emissão e revogação | P4 e P9 |
| `design/README.md` | "Ativar CLI" e "Meus dispositivos" estão "a fazer" | Mockups na primeira tarefa do frontend (P1); README atualizado no fechamento |
| Esqueleto (`apps/mcp-server`, `plugin/`) | Servidor sem ferramentas; plugin vazio | Preenchidos aqui |
| 008, 010–014 (specs não aprovadas) | Dependem do login, da verificação comum e do registro das ferramentas | `session.ts` e `registry.ts` são o ponto de extensão; nota "Deixado pronto pela 007" nas specs no fechamento |

## Estratégia de testes

Cada teste é escrito antes e precisa falhar pelo motivo esperado.

**Aceite — `tests/acceptance/RF-011-login-cli.feature` + `steps/cli.steps.ts`** (os cenários de CLI falam com o MCP server real por stdio, usando o cliente do SDK):

| Cenário da spec | Como é testado |
|---|---|
| Login por device flow | `login_start` devolve a instrução; o Playwright confirma em `/cli/ativar`; `login_wait` devolve "Conectado a Acme como ana@acme.com."; o evento é lido no banco |
| Repositório local vinculado | Repositório Git temporário com `origin` = `git@github.com:acme/payments.git` e `acme/payments` vinculado (fake de GitHub) |
| Repositório não vinculado | `origin` de um repositório sem vínculo |
| Dev em mais de um tenant | Mesma identidade fake com `User` em Acme e Globex; escolhe Globex na tela; `GET /me` com o token responde Globex |
| Código expirado | O step apaga as chaves do código no Redis (equivale ao fim do TTL); `login_wait` devolve o texto. O TTL real é coberto no teste da API com TTL de 1 s |
| Código inválido no console | "ZZZZ-0000" na tela |
| Comando sem login | `list_issues` com o cofre vazio (P7) |
| Token revogado | Revoga em "Meus dispositivos"; chama uma ferramenta |
| Tenant suspenso | Suspende pelo `PATCH /platform/tenants/{id}`; chama uma ferramenta |
| Auditor tenta comando de pipeline | `save_spec` com token de Auditor (P7) |
| MCP server aplica o tenant do token | `get_rules` e `search_knowledge` com token de Acme não devolvem nada de Globex; exemplo com `list_issues` fica `@depende-010 @fixme` (P7) |

Também no aceite: `RF-003` "Desativar usuário revoga tokens de CLI" (sem as tags) e o exemplo `cli_tokens` em `RF-001`.

**e2e — `tests/e2e/dispositivos.spec.ts`:** axe nas duas telas novas e no diálogo "Dispositivos" (claro e escuro); a pessoa sem `users.manage` não vê a ação.

**API (`apps/api/tests`):**
- `cli-device-flow.test.ts`: iniciar; pendente; `SLOW_DOWN`; confirmar; trocar uma vez só; TTL de 1 s → `EXPIRED_TOKEN`; `approve` com token de CLI → 403; `tenantId` de empresa alheia → 403; código já confirmado → 410; `cli_token.issued` na mesma transação.
- `cli-token-auth.test.ts`: token válido dá o mesmo `/me` da sessão; revogado, vencido, desconhecido, tenant suspenso; renovação no máximo uma vez por hora; `X-Issue-Pilot-Agent` válido e inválido; o valor do token não aparece em log nem em resposta de erro.
- `cli-tokens.test.ts`: listar os próprios; `userId` de outro sem `users.manage` → 403; revogar o próprio, o de outro (com e sem permissão) e o de outro tenant (404); `cli_token.revoked` com `reason`.
- `rate-limit.test.ts`: 11ª abertura do fluxo no minuto pelo mesmo IP → 429 com `Retry-After`; limite por token; limite da busca.
- `repositories.test.ts`: `resolve` com as formas de remote, maiúsculas, não vinculado, projeto sem acesso, URL inválida.
- `users.test.ts`: desativar revoga todos os tokens e grava os eventos.

**Banco (`packages/db/tests`):** `cli-tokens.test.ts` (RLS, sem `DELETE` para o `app_user`, função de hash sem tenant definido, função dos tenants do usuário) e `cli-tokens-repo.test.ts`; `isolation.test.ts` com a tabela nova; migração aplicada, revertida e aplicada de novo.

**Contrato:** `cli-parity.test.ts` (Zod × OpenAPI); `pnpm contract:check`; `catalog-parity.test.ts` com `AGENT_NAMES`.

**Unidade:**
- Domínio: estado e renovação do token; `userCode`; `parseRemoteUrl`.
- MCP server: cofre em arquivo (permissão `0600`, apagar); tradução de cada código de erro no texto da spec; verificação comum (sem token, sem permissão de pipeline); ferramentas com `fetch` simulado; registro com os doze nomes; servidor de ponta a ponta pelo transporte em memória do SDK.

## Riscos e decisões

- **Dependências novas:**
  - `esbuild` (dev, em `apps/mcp-server`): gera um arquivo único para `plugin/server/`, para o plugin rodar sem `pnpm install` na máquina do dev.
  - `@issue-pilot/contracts` como dependência do `mcp-server` (interna).
  - `ioredis` como devDependency da raiz, só para o step "Código expirado".
  - Nenhuma biblioteca de cofre: módulo nativo não entra num bundle de arquivo único.
- **ADR-0010 (proponho abrir): distribuição do plugin e guarda do token.**
  - Opção recomendada: bundle do MCP server dentro do plugin; cofre por comando do sistema (`security` no macOS, `secret-tool` no Linux, DPAPI via PowerShell no Windows) e arquivo `0600` em `~/.issue-pilot/` quando o cofre não existe.
  - Alternativa: publicar o MCP server no npm, iniciar por `npx` e usar `@napi-rs/keyring`. Exige publicação e pipeline de release antes do lançamento.
  - Marketplace: a 007 entrega o plugin carregável por pasta local. O repositório público do marketplace fica para o lançamento (este repositório é privado e os clientes não o leem). Se você quiser o marketplace já agora, é uma tarefa a mais e uma decisão sobre onde ele mora.
- **Cofre por comando do sistema:** passar o token por argumento o expõe na lista de processos. A implementação precisa entregar o token por stdin onde o comando aceita; onde não aceita (a conferir no macOS), o ADR registra o risco ou cai para o arquivo.
- **Formato do plugin:** `.claude-plugin/plugin.json`, `.mcp.json` com `${CLAUDE_PLUGIN_ROOT}` e a pasta de trabalho do MCP server (necessária para ler o remote) serão conferidos na documentação do Claude Code na primeira tarefa do plugin, não de memória.
- **Renovação a cada uso:** gravar em toda requisição é uma escrita por chamada. O plano grava só quando a última renovação tem mais de 1 hora; a diferença para a spec é de no máximo 1 hora em 90 dias. Se você quiser a gravação literal, digo o custo.
- **Limitador com o Redis fora:** o limite por token e o da busca deixam passar e logam (a API continua no ar); o device flow já depende do Redis e responde 503.
- **IP atrás do proxy:** o limite por IP depende de `X-Forwarded-For` vindo do ALB (Caddy no compose). Vou conferir a configuração de proxy confiável da API; sem ela, todos os devs dividiriam um IP ou o cabeçalho poderia ser forjado.
- **Adivinhação do `userCode`:** oito caracteres de um alfabeto reduzido, 10 minutos de vida e 10 tentativas por minuto por usuário logado.
- **Volta do login para `/cli/ativar`:** quem abre o link sem sessão precisa voltar à tela com o código depois do login. Vou conferir se o `/auth/sign-in` preserva o destino; se não preservar, é ajuste desta feature.
- **`TENANT_SUSPENDED` no console:** o console pode depender do `FORBIDDEN` atual para a página de bloqueio; a troca do código inclui esse ajuste e o teste da 001.
- **Varredura de segredos no que o MCP serve:** trechos já passam pela varredura na ingestão (006); o texto das regras não passa por nenhuma. Não incluí isso na 007; se você quiser, entra em `get_rules`.
- **Margens da spec que o plano fechou sem pergunta:** tokens vencidos não são apagados; o vínculo do repositório não é gravado em disco (é resolvido a cada início do MCP server); não há `/issue-pilot:logout` (revogação só pelo console).

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (MCP server com o SDK oficial; plugin só fala pelo MCP server; mesmas rotas e permissões do console)
- [x] Contrato atualizado antes do código (13 itens do OpenAPI e 5 do modelo de dados na Fase A)
- [x] Testes de aceite antes da implementação
- [x] Sem segredos no código; variáveis novas no `.env.example`
- [x] Tabela nova com `tenant_id`, RLS e teste de isolamento; `domain_events` só recebe inserção
