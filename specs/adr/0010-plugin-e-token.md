# ADR-0010 — Distribuição do plugin e guarda do token de CLI

- **Status:** aceita
- **Data:** 2026-12-08
- **Decisor:** Luigi

## Contexto

O plugin do Claude Code (feature 007) inicia o MCP server local por stdio (`.mcp.json`) e precisa guardar o token de CLI do dev na máquina dele, "com segurança (keychain do sistema; arquivo com permissão restrita como fallback)". O MCP server é um pacote do monorepo (`apps/mcp-server`), com dependências próprias; o dev não roda `pnpm install`. A spec decide que o plugin é distribuído por um marketplace Git próprio, e este repositório é privado. Não há pipeline de publicação nem custo de infraestrutura antes do lançamento.

Conferido na documentação do Claude Code em 2026-12-08: o manifesto fica em `.claude-plugin/plugin.json` (só `name` é obrigatório); `commands/`, `agents/`, `skills/`, `hooks/` e `.mcp.json` ficam na raiz do plugin; o `.mcp.json` tem a chave `mcpServers`, e `${CLAUDE_PLUGIN_ROOT}` é expandido em `command`, `args` e `env`; o servidor stdio recebe `CLAUDE_PROJECT_DIR` no ambiente (a pasta de trabalho do processo não é documentada); as ferramentas aparecem como `mcp__plugin_<plugin>_<servidor>__<ferramenta>`; `claude --plugin-dir <pasta>` carrega o plugin sem marketplace.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. MCP server empacotado num arquivo único dentro do plugin (`plugin/server/`), token no cofre do sistema por comando do SO | Nada a publicar; o plugin roda só com o Node; sem módulo nativo | Um comando por sistema para manter; onde o comando só aceita o segredo por argumento, ele aparece na lista de processos |
| B. MCP server publicado no npm, iniciado por `npx`, com `@napi-rs/keyring` | API única de cofre; atualização pelo npm | Exige publicação e pipeline de release antes do lançamento; módulo nativo por plataforma; `npx` baixa código a cada instalação |
| C. Só arquivo com permissão restrita | O mais simples | Não atende à spec (cofre do sistema primeiro) |

## Decisão

Escolhemos **A**. O `apps/mcp-server` é empacotado com `esbuild` em `plugin/server/main.js` (gerado, fora do Git) e o `.mcp.json` do plugin o inicia com `node ${CLAUDE_PLUGIN_ROOT}/server/main.js`. A pasta do projeto do dev vem de `CLAUDE_PROJECT_DIR` (com a pasta de trabalho do processo como alternativa).

O token fica atrás da interface `TokenStore`: cofre do sistema por comando (`security` no macOS, `secret-tool` no Linux, DPAPI via PowerShell no Windows) e, quando o cofre não existe ou falha, arquivo com permissão `0600` na pasta de configuração do usuário. O token é entregue ao comando por stdin sempre que o comando aceita.

A feature 007 entrega o plugin carregável por pasta local (`claude --plugin-dir ./plugin`). O repositório público do marketplace é criado no lançamento.

## Consequências

- **Positivas:** nenhuma publicação, conta ou custo antes do lançamento; nenhuma dependência nativa; o MCP server continua testável dentro do monorepo.
- **Negativas / riscos aceitos:** o `.mcp.json` cai em `http://localhost:3000/api` quando `MCP_API_URL` não está definida (serve ao uso por pasta local); antes de publicar no marketplace, o padrão precisa ser a API de produção, vinda de `API_URL` na geração do plugin; três caminhos de cofre para testar, e só o do sistema em que o teste roda é exercitado de verdade; no arquivo de fallback o token fica em texto, protegido só pela permissão do arquivo; o bundle precisa ser gerado antes de usar o plugin e antes de publicar no marketplace.
- **O que precisaria acontecer para revermos:** criação do pipeline de release (a opção B fica viável); um sistema em que o comando do cofre não aceite o segredo por stdin e o fallback em arquivo não seja aceitável para o cliente.
