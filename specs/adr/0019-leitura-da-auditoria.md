# ADR-0019 — Leitura da auditoria: escopo, detalhe e catálogo de eventos

- **Status:** aceita
- **Data:** 2026-12-20
- **Decisor:** Luigi

## Contexto

A feature 015 abre a trilha de auditoria (`domain_events`) para quem tem `audit.read`. Três fatos do que já existe forçam decisões:

- desde a 012, os eventos só levam ids: o texto do feedback, a explicação do conflito, a justificativa, a nota da decisão e o resumo de um gate ficam nas tabelas de cada feature, lidas até aqui só por quem executa ou decide a pipeline;
- `audit.read` pode ser dado num projeto só, e parte dos eventos de projeto (`project.*`, `repository.linked`, `repository.unlinked`, `repository.claude_md_checked`) foi gravada sem `project_id`, com o projeto só no payload. A tabela é append-only: as linhas antigas não podem ser corrigidas;
- o tipo do evento é texto livre no código (67 tipos gravados, sem lista única), e a tela precisa de um rótulo para cada um.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. Rota de detalhe que resolve os ids no servidor, sob `audit.read`; escopo pela coluna com o payload como reserva nas linhas antigas; catálogo fechado de tipos | O Auditor vê a entrega inteira com uma permissão só; o escopo vale para o histórico; tipo novo sem rótulo não compila | `audit.read` passa a dar leitura de textos de outras tabelas; a consulta tem um caso especial para linhas antigas |
| B. A tela chama as rotas de cada feature (`/issues/{key}`, `/gate-runs`, `/overrides`) para montar o detalhe | Nenhuma rota nova | Cada rota tem regra de acesso própria (o Auditor restrito a um projeto não passa em todas); a tela conheceria o formato de cada payload; várias chamadas por evento |
| C. Copiar os textos para o payload dos eventos daqui em diante | Leitura simples | Contraria a decisão da 012 (texto do cliente fora de `domain_events`); não cobre o histórico |
| D. Afrouxar o trigger para preencher `project_id` nas linhas antigas | Consulta sem caso especial | Quebra a garantia de imutabilidade que a própria auditoria precisa |

## Decisão

Opção A.

- **Detalhe.** `GET /audit-events/{eventId}` devolve o evento com o que ele cita resolvido: feedback (texto, conflitos com regra ou documento e versão, explicação), override (justificativa, explicação, decisão e nota), mudança de escopo, execução de gate (resumo e achados, que só trazem referências `arquivo:linha`) e o texto das versões de regra citadas. Quem tem `audit.read` sobre o evento lê esses textos, inclusive o da revisão vinda do GitHub. A spec não é devolvida: a auditoria mostra só o número da versão.
- **Escopo.** Com `audit.read` no tenant inteiro, todos os eventos. Com `audit.read` só em projetos: eventos com `project_id` nesses projetos; eventos dos tipos de projeto gravados antes da 015 cujo `payload.projectId` é um desses projetos; e eventos `rule.*` sem projeto. Eventos de usuários, integrações, configurações, base de conhecimento e templates do tenant ficam só para o escopo de tenant; `role.assigned` e `role.unassigned` também, mesmo quando o papel é de um projeto e o evento grava `project_id` (são eventos de usuário; decisão de 2026-12-21, na revisão independente). A regra é uma função pura do domínio (`auditVisibility`), aplicada pelo repositório na lista e no detalhe; evento fora do escopo responde 404.
- **Pessoas.** O detalhe traz em `people` o nome dos usuários que o payload cita pelo id (`userId`, `requestedBy`, `decidedBy`, `approverId`). O filtro "Pessoa ou agente" lê `GET /audit-events/actors`: só o id, o nome e se a pessoa está ativa, de quem é ator, ou executou um agente, nos eventos que quem lê enxerga (a desativada continua na lista, marcada: ela tem eventos na trilha). Quem lê a auditoria não ganha `users.manage` nem vê e-mails por essas rotas (decisão de 2026-12-21): no detalhe, o autor do feedback e quem pediu ou decidiu saem só com id e nome (`AuditFeedback`, `AuditOverride` e `AuditScopeChange`).
- **Daqui em diante.** Os serviços de projetos e repositórios gravam `project_id` na coluna.
- **Catálogo.** Os tipos de evento ficam numa lista única no domínio, espelhada em `packages/contracts` com o rótulo em pt-BR (teste de paridade). `appendEvent` só aceita tipo do catálogo. Tipo desconhecido que exista no banco aparece na tela com o próprio código.

## Consequências

- **Positivas:** a permissão `audit.read` basta para auditar uma entrega; o escopo de projeto vale também para o histórico; um evento novo não chega à tela sem rótulo.
- **Negativas / riscos aceitos:** dar `audit.read` a alguém é dar leitura dos textos de feedback, revisão e decisão dos projetos do escopo; a consulta da lista tem uma condição a mais sobre o payload; `GET /audit-events/actors` lê os atores distintos de toda a trilha do escopo a cada abertura da tela (pesa só com volume); anonimização de usuário e expurgo de eventos com mais de 5 anos continuam sem rotina (pendência de lançamento).
- **O que precisaria acontecer para revermos:** um papel que deva ver a trilha sem ver os textos (pediria uma permissão separada para o detalhe); volume em que a contagem da lista pese (paginação por cursor); a rotina de anonimização, que decide o que fazer com `actor_id` e com os textos citados.
