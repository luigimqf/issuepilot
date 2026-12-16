# ADR-0016 — Contas externas vinculadas pelo próprio usuário

- **Status:** aceita (substitui a decisão Q9 do PRD, da feature 001)
- **Data:** 2026-12-15
- **Decisor:** Luigi

## Contexto

O `/issue-pilot:list` só importa as tarefas de quem tem a conta do Jira vinculada (`users.issue_tracker_account_id`). Pela Q9, o vínculo saía do e-mail exposto pelo Jira ou, na falta dele, do Tenant Admin, que digitava o id da conta de cada pessoa. O Jira Cloud pode ocultar o e-mail, e o Tenant Admin costuma ser alguém que não vai fazer isso por pessoa. Além disso, um id digitado por terceiro não prova que a conta é de quem a recebe.

Restrições: nenhum token de usuário guardado sem necessidade; a Atlassian aceita uma Callback URL por app; a volta do navegador precisa estar no mesmo host do console (cookie `ip_oauth_binding`).

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. O próprio usuário vincula, pelo login no fornecedor | Prova de posse; sem digitar id; não depende do Admin | Um consentimento a mais por pessoa; escopo `read:me` no app da Atlassian |
| B. O próprio usuário digita ou escolhe a conta numa lista | Sem OAuth | Sem prova de posse: qualquer um escolheria a conta de outro |
| C. Manter o Admin informando (Q9) | Nada a construir | É o problema relatado |

Para a volta do login, foram consideradas uma rota própria (exigiria outra URL ou outro app na Atlassian) e a rota que já existe.

## Decisão

Opção A.

- **Regra geral.** Todo vínculo de conta externa de um usuário é feito por ele mesmo, em Minha conta, pelo login no fornecedor. O Admin não informa nem vê dado de conta de outra pessoa; vê só se ela está vinculada. Vale para o Jira e para qualquer fornecedor futuro.
- **Prova de posse.** Autorização só com `read:me`. O servidor lê o id e o nome, confere com o token da integração que a conta existe e está ativa no site do tenant, e descarta o token do usuário.
- **Rota de volta única, com propósito no `state`.** `GET /integrations/jira/oauth/callback` atende a conexão do tenant e o vínculo do usuário. O propósito fica no conteúdo do `state`, no Redis. O prefixo do `state` só escolhe a tela de volta quando o conteúdo já não existe; nunca autoriza nada.
- **Vínculo por e-mail.** Continua, porque é feito pelo sistema. Não vale para quem desvinculou a própria conta, até ela vincular de novo.
- **Uma conta, um usuário.** Índice único por tenant. Desativar o usuário solta a conta.
- **Responsável pela tarefa.** Desvincular, trocar de conta ou ser desativado não tira a pessoa do lugar de responsável. `issues.external_assignee_id` guarda a conta da última leitura do tracker, para distinguir "ficou sem vínculo" de "mudou de responsável".
- **Passo que precisa da conta.** Passo que leia dados do usuário no fornecedor, ou que aja por ele, para e diz que falta a conexão. Hoje só a importação do `/issue-pilot:list` é assim. Comentários e transições saem pela conta da integração e não dependem do vínculo.

## Consequências

- **Positivas:** ninguém depende do Admin; a posse da conta é provada; menos dado pessoal exposto; o modelo aceita outros fornecedores pelo mesmo fluxo.
- **Negativas / riscos aceitos:** um passo a mais no primeiro acesso; o nome da conta fica guardado em `users` e o id do responsável em `issues` (nunca em log nem em evento); quem troca de conta continua responsável pelas tarefas da conta antiga até o Jira mudar ou outro usuário vinculá-la.
- **O que precisaria acontecer para revermos:** SSO corporativo que já traga a conta do fornecedor; necessidade de agir no Jira em nome do usuário (exigiria guardar token); a Atlassian passar a separar os consentimentos por escopo de um jeito que afete a integração do tenant.
