# ADR-0011 — O `CLAUDE.md` do cliente no servidor

- **Status:** aceita
- **Data:** 2026-12-08
- **Decisor:** Luigi

## Contexto

A constituição (§2) e o ADR-0002 dizem que o código-fonte do cliente não é enviado ao backend: a IA de spec e código roda no Claude Code do dev. O `CLAUDE.md` do repositório do cliente é um caso à parte. Desde a feature 003 o servidor o lê do GitHub para conferir as seções obrigatórias. A feature 008 precisa de mais dois usos: comparar o arquivo com as regras do tenant (ADR-0007, achados de consistência) e conferir o arquivo local do dev no `/issue-pilot:doc`, antes do push.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| Tratar o `CLAUDE.md` como configuração: o servidor lê do GitHub, envia à Claude API para a checagem de consistência e aceita o conteúdo local do plugin sem gravar | O conflito `CLAUDE.md` × regra não pode ser contornado pelo dev; uma só leitura das seções (servidor); o dev vê a diferença antes do push | Um arquivo do repositório do cliente sai para a Claude API; o plugin envia conteúdo local ao backend |
| Checar tudo no plugin (seções e conflito com regras no Claude Code do dev) | Nenhum conteúdo do repositório no servidor | Veredito contornável; duas implementações da leitura das seções; a saúde do console não teria o resultado |

## Decisão

Escolhemos a primeira opção. O `CLAUDE.md` é configuração do projeto, não código-fonte, e é o único arquivo do repositório do cliente que o servidor lê.

- **Leitura:** o servidor lê o arquivo do GitHub, pela instalação do tenant, no branch padrão (API, feature 003) e no commit validado (worker, feature 008).
- **Claude API:** o worker envia o conteúdo à Claude API só para a checagem `CLAUDE.md` × regra, delimitado como dado e depois da varredura de segredos. O consumo é gravado em `ai_usage_records`.
- **Conteúdo local do plugin:** `POST /repositories/{id}/claude-md-check` aceita `content` de até 200 000 caracteres. O servidor confere as seções e compara o hash com o do conteúdo validado. Nada é gravado, nenhum evento é gerado, nenhuma IA é chamada, e o resultado não entra em nenhuma decisão do servidor (o bloqueio de `spec` e `dev` olha o que foi validado no branch padrão).
- **Persistência:** o servidor guarda só o resultado (status, seções faltando, commit) e o SHA-256 do conteúdo. O conteúdo não vai para o banco, para a fila nem para log.
- Qualquer outro arquivo do repositório do cliente continua fora do backend.

## Consequências

- **Positivas:** um veredito único e auditável para o `CLAUDE.md`; a saúde do console e a do plugin mostram o mesmo resultado; o dev confere o arquivo local sem publicar nada.
- **Negativas / riscos aceitos:** o `CLAUDE.md` do cliente sai da AWS para a Claude API (como já saem trechos de documentos e regras, ADR-0007); um segredo escrito no arquivo depende da varredura para não sair; custo de IA por arquivo alterado e por regra alterada, reduzido pelo agrupamento por hash (plano da feature 008).
- **O que precisaria acontecer para revermos:** exigência de cliente para não enviar nenhum arquivo do repositório a terceiros (aí a checagem de conflito vira opcional por tenant), ou necessidade de ler outros arquivos do repositório no servidor.
