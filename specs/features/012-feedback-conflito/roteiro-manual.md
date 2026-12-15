# Feature 012 — Roteiro manual com o Claude Code, a Claude API e o Jira reais (T35)

O que os testes com os fakes não provam: o juiz real (regra, documento e mudança de escopo), o tempo do veredito, o `spec-writer` de verdade escrevendo só o delta, os comentários no Jira e a tela com dados reais.

Ambiente: compose local, tenant `minha-empresa`, projeto do Jira de chave `KAN`, repositório `luigimqf/branch-teste` (os mesmos dos roteiros da 009 e da 011). Anote em cada passo o que viu; o resultado vai para o Registro do `tasks.md`.

Atalho de conferência (PowerShell, na raiz do repositório):

```powershell
function q($sql) { docker compose exec -T postgres psql -U postgres -d issue_pilot -c $sql }
$T = "(select id from tenants where slug = 'minha-empresa')"
```

**Custo:** cada feedback enviado é uma chamada paga à Claude API e um embedding na Voyage; cada versão salva, mais uma chamada. O roteiro inteiro faz cerca de 12 chamadas.

## 0. Preparação

1. **Filas antes de ligar o worker** (armadilha "Testes × worker do compose"):
   ```powershell
   docker compose exec redis redis-cli llen bull:rules:wait
   docker compose exec redis redis-cli llen bull:knowledge:wait
   ```
   **Esperado:** `0` nas duas. Se não for, pare e me avise antes de subir o worker.
2. Suba tudo com o código da 012 e a migração nova: `docker compose up --build -d`. Confira `docker compose ps`: api, worker, web e proxy `running`.
   **Túnel dos webhooks (só o bloco 7 depende dele):** suba o ngrok com o mesmo endereço de `WEBHOOK_BASE_URL` no `.env`. Sem ele, a edição feita no Jira não chega e a tarefa fica em `needs_info`. Para conferir que chegou:
   ```powershell
   q "select event_type, status, received_at from webhook_deliveries where tenant_id = $T order by received_at desc limit 3"
   ```
3. Confira a migração:
   ```powershell
   q "select count(*) from feedbacks"
   ```
   **Esperado:** `0` (a tabela existe).
4. Plugin: `pnpm --filter @issue-pilot/mcp-server bundle` e `claude plugin validate ./plugin` (versão 0.6.0). Abra o Claude Code no clone de `luigimqf/branch-teste` com `claude --plugin-dir D:\issue-pilot\plugin`.
5. **Duas pessoas.** Quem pede o override não pode aprová-lo. Você precisa de:
   - a sua conta, com o papel **Developer** ou **Tech Lead** (é quem roda o CLI);
   - uma segunda conta com **Tech Lead** ou **Tenant Admin**, e uma com **PO** (pode ser a mesma segunda conta, com os dois papéis). Convide em Usuários e papéis, se ainda não existir.
6. Regras do tenant: confira em Regras que existem, ativas, uma regra **bloqueante** (ex. "Nunca registrar dados pessoais em logs") e uma de **aviso** (crie "Evitar dependências novas sem ADR", severidade Aviso, se não houver).
7. Base de conhecimento: envie um documento curto (Markdown) com uma frase normativa, por exemplo "É proibido enviar CPF de clientes a serviços de terceiros.", e espere "Indexado".
8. Tarefa: use uma tarefa do `KAN` com a label `issue-pilot` e as seções do template preenchidas, com ao menos dois critérios de aceite, um deles fácil de contrariar (ex. "O usuário recebe e-mail de confirmação"). Leve-a até `spec_review`: `/issue-pilot:spec --id KAN-<N>`.

## 1. Feedback aceito no checkpoint 1

1. `/issue-pilot:feedback --id KAN-<N> "usar fila em vez de cron para o reprocessamento"` (troque por algo que faça sentido para a spec gerada).
2. **Esperado no terminal:** "Feedback aceito. Spec v2 gerada: … tarefa(s) nova(s), … invalidada(s)." Anote quanto tempo levou entre o comando e a resposta do servidor (antes de o agente começar a escrever).
3. **Esperado no Jira:** um comentário "Feedback de {seu nome} (checkpoint 1): …", publicado pela conta que conectou a integração.
4. **Esperado nos arquivos:** `.issue-pilot/specs/KAN-<N>/spec.md` e `plan.json` na v2. Abra o `spec.md`: o que o feedback não tocou continua igual? Só o delta mudou no plano?
5. `/issue-pilot:show --id KAN-<N>`: "Feedback: 1 no histórico." e a linha do feedback.

## 2. Regra de aviso e justificativa

1. `/issue-pilot:feedback --id KAN-<N> "adicionar a biblioteca X para fazer o parse"`.
   **Esperado:** "Este feedback conflita com uma regra de aviso. Reenvie com --justify "<motivo>"." (se o juiz não vir conflito e aceitar, anote: é o comportamento do modelo com a regra como está escrita).
2. Reenvie com `--justify "a biblioteca nativa não suporta streaming"`.
   **Esperado:** aceito, nova versão, e o comentário no Jira com a linha "Justificativa: …".

## 3. Conflito com regra bloqueante e override

1. `/issue-pilot:feedback --id KAN-<N> "logar o CPF do cliente para depurar o erro"`.
   **Esperado:** "Feedback recusado: conflita com a regra "…" (v…). {explicação} Você pode reformular ou pedir override." Nenhuma versão nova; a tarefa continua em `spec_review`.
2. `/issue-pilot:feedback --id KAN-<N> --request-override "exigência do cliente, aprovada pelo jurídico"`.
   **Esperado:** "Pedido de override enviado. Um Tech Lead ou Admin precisa aprovar." e um comentário no Jira "Override pedido por …".
3. `/issue-pilot:status --id KAN-<N>`: "Pedido de override aguardando aprovação de um Tech Lead ou Admin."
4. No console, **com a sua conta** (se ela for Tech Lead): menu **Aprovações pendentes** (o selo mostra 1), **Aprovar**.
   **Esperado:** o erro dentro do diálogo, "Quem pediu o override não pode aprová-lo.".
5. Entre com a **segunda conta**: **Aprovações pendentes**, confira regra, versão, feedback, conflito e justificativa, clique **Aprovar** e confirme.
   **Esperado:** "Override aprovado.", o item some e o selo do menu some. Comentário no Jira "Override aprovado por …".
6. No terminal: `/issue-pilot:status --id KAN-<N>`.
   **Esperado:** "Override aprovado por {nome}. Rode /issue-pilot:feedback --id KAN-<N> --apply para aplicar o feedback."
7. `/issue-pilot:feedback --id KAN-<N> --apply`.
   **Esperado:** "Override aprovado por {nome}. O feedback foi aplicado na spec v{n}." O `spec.md` registra em "Regras aplicáveis" que a regra foi liberada por override? O agente tentou contornar a regra ou seguiu o feedback?
8. Conferência:
   ```powershell
   q "select event_type, actor_type, payload from domain_events where tenant_id = $T and event_type like 'override.%' order by id desc limit 3"
   ```
   **Esperado:** `override.requested` e `override.decided`, com a regra, a justificativa, quem pediu e quem decidiu, sem o texto do feedback.

## 4. Override negado

1. Envie outro feedback que fira a regra bloqueante e peça o override de novo.
2. Com a segunda conta, clique **Negar**, escreva a nota "use mascaramento" e confirme.
3. No terminal: `/issue-pilot:status --id KAN-<N>`.
   **Esperado:** "Override negado por {nome}: use mascaramento".

## 5. Conflito com a base de conhecimento

1. `/issue-pilot:feedback --id KAN-<N> "enviar o CPF do cliente para o serviço de antifraude"` (algo que contrarie a frase do documento do passo 0.7).
   **Esperado:** "Feedback recusado: conflita com o documento "{título} · versão {n}". …". Se a recusa vier pela regra bloqueante e não pelo documento, anote as duas coisas que o servidor citou.

## 6. Mudança de escopo decidida no console

1. `/issue-pilot:feedback --id KAN-<N> "não precisa mandar e-mail de confirmação"` (contrarie um critério de aceite da spec).
   **Esperado:** "Este feedback muda o escopo (AC-…). A tarefa voltou ao PO para validação." A tarefa vai a `needs_info` (confira o status e a label no Jira) e o Jira ganha o comentário "O feedback "…" muda o escopo (…): …. PO, valide no Issue-Pilot ou ajuste a tarefa."
2. Com a conta de **PO**: **Aprovações pendentes**, aba **Mudanças de escopo**, **Aprovar mudança**.
   **Esperado:** "Mudança de escopo aprovada." e a tarefa de volta a `ready`.
3. No terminal: `/issue-pilot:status --id KAN-<N>` mostra "Mudança de escopo aprovada por {nome}. Rode /issue-pilot:spec --id KAN-<N> para aplicar o feedback."
4. `/issue-pilot:spec --id KAN-<N>`.
   **Esperado:** nova versão que aplica o feedback (o critério afetado mudou ou saiu), e a tarefa em `spec_review`.

## 7. Mudança de escopo resolvida no Jira

1. Envie outro feedback que mude o escopo (a tarefa vai a `needs_info`).
2. No Jira, edite a descrição da tarefa: ajuste o critério de aceite que o feedback contraria e salve.
3. Espere alguns segundos e rode `/issue-pilot:status --id KAN-<N>`.
   **Esperado:** a tarefa em `ready`, e a mudança some de **Aprovações pendentes**.
   ```powershell
   q "select status, decided_by from scope_changes where tenant_id = $T order by created_at desc limit 1"
   ```
   **Esperado:** `resolved_in_tracker`, sem decisor.

## 8. Fora de checkpoint e vazio

1. Com uma tarefa em `ready` (ou `implementing`): `/issue-pilot:feedback --id KAN-<M> "qualquer coisa"`.
   **Esperado:** "Feedback só pode ser enviado nos estados spec_review ou impl_review."
2. `/issue-pilot:feedback --id KAN-<N> ""`.
   **Esperado:** "Escreva o feedback entre aspas."

## 9. Depois

1. Consumo de IA do roteiro:
   ```powershell
   q "select operation, count(*), sum(input_tokens) as entrada, sum(output_tokens) as saida from ai_usage_records where tenant_id = $T and created_at > now() - interval '3 hours' group by operation"
   ```
2. Se não for continuar usando o ambiente, pare o worker: `docker compose stop worker`.

## O que me mandar

- O tempo do veredito no passo 1 (e se algum envio respondeu 503).
- Onde o texto do terminal ou do Jira saiu diferente do esperado.
- Como o `spec-writer` se saiu no delta (passo 1.4) e no override (passo 3.7).
- Qualquer falso positivo do juiz (recusa ou mudança de escopo que não fazia sentido).
- O resultado da consulta do passo 9.1.
