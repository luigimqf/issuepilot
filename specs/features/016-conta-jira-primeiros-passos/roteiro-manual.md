# Feature 016 — Roteiro manual com o Jira e o Claude Code reais (T30)

O que os testes com os fakes não provam: o login real na Atlassian só com `read:me`, a resposta do Jira para uma conta de fora do site, a convivência do vínculo com a conexão da empresa e o aviso no terminal.

Ambiente: compose local, tenant `minha-empresa`, projeto do Jira de chave `KAN`, repositório `luigimqf/branch-teste` (os mesmos dos roteiros anteriores). Anote em cada passo o que viu; o resultado vai para o Registro do `tasks.md`.

Atalho de conferência (PowerShell, na raiz do repositório):

```powershell
function q($sql) { docker compose exec -T postgres psql -U postgres -d issue_pilot -c $sql }
$T = "(select id from tenants where slug = 'minha-empresa')"
```

**Custo:** nenhuma chamada à Claude API neste roteiro.

## 0. Preparação

1. **Filas antes de ligar o worker** (armadilha "Testes × worker do compose"):
   ```powershell
   docker compose exec redis redis-cli llen bull:rules:wait
   docker compose exec redis redis-cli llen bull:knowledge:wait
   ```
   **Esperado:** `0` nas duas. Se não for, pare e me avise antes de subir o worker.
2. Suba tudo com o código da 016: `docker compose up --build -d`. Confira `docker compose ps`: api, worker, web e proxy `running`.
3. Use sempre `http://localhost:3000` no navegador, nunca o endereço do túnel: a volta do login precisa estar no mesmo host do console.
4. Plugin: `pnpm --filter @issue-pilot/mcp-server bundle`. Abra o Claude Code no clone de `luigimqf/branch-teste` com `claude --plugin-dir D:\issue-pilot\plugin`.
5. Veja como a sua conta está hoje (o vínculo automático da 010 pode já ter acontecido):
   ```powershell
   q "select email, issue_tracker_account_id is not null as vinculada, issue_tracker_account_name from users where tenant_id = $T"
   ```
6. Tenha à mão: uma tarefa do `KAN` atribuída a você, com a label `issue-pilot`; e uma segunda conta Atlassian que **não** esteja no seu site do Jira (uma conta gratuita nova serve).
7. **App da Atlassian liberado para outras contas.** App OAuth em desenvolvimento só aceita o dono: qualquer outra conta vê "You don't have access to this app. This application is in development…". Em developer.atlassian.com → *My apps* → o app → **Distribution** → *Edit*: *Distribution status* = **Sharing**, preencha *Vendor name*, *Privacy policy* (qualquer URL sua serve para teste) e a declaração de dados pessoais (o app guarda o id e o nome da conta: *Yes*), e salve. Em produção é obrigatório do mesmo jeito: sem isso, nem o Admin de um cliente conecta o Jira.

## 1. Desvincular e o aviso no terminal

1. Menu **Minha conta**. Se a conta estiver vinculada, clique **Desvincular**, leia o diálogo e confirme. (Se não estiver, vá direto ao passo 2.)
   **Esperado:** "Conta do Jira desvinculada." e o botão **Vincular conta do Jira**.
2. No Claude Code: `/issue-pilot:list`.
   **Esperado:** as tarefas que você já tinha **continuam** na lista, seguidas de "Sua conta do Jira ainda não está vinculada. Vincule em http://localhost:3000/minha-conta."

## 2. Vincular a própria conta

1. Em **Minha conta**, clique **Vincular conta do Jira**.
   **Esperado:** a tela da Atlassian pede só acesso ao seu perfil ("User identity"), sem permissão do Jira.
2. Clique em cancelar na Atlassian.
   **Esperado:** volta a Minha conta com "Vínculo cancelado. Nada foi alterado."
3. Clique de novo em **Vincular conta do Jira** e autorize.
   **Esperado:** "Conta do Jira vinculada." e "Vinculada a {seu nome no Jira}".
4. `/issue-pilot:list` no Claude Code.
   **Esperado:** suas tarefas, sem o aviso.
5. **A conexão da empresa continua funcionando:** com a conta de Tenant Admin, em **Integrações**, clique **Testar conexão** no Jira.
   **Esperado:** "Conectada". Repita este passo mais de uma hora depois, para cobrir a renovação do token.

## 3. Conta de fora do site (o passo que mais importa)

1. Numa janela anônima, entre no console com a sua conta e, na Atlassian, com a segunda conta, a que não está no site.
2. **Minha conta** → **Trocar conta** → autorize com a segunda conta.
   **Esperado:** "Esta conta não faz parte do Jira conectado à empresa. Entre na Atlassian com a conta que você usa no trabalho." e a conta anterior continua vinculada.
3. Se aparecer "Não foi possível vincular a conta do Jira. Tente de novo." ou, pior, "Conta do Jira vinculada.", anote e me mande a linha do log (ela não traz dado pessoal):
   ```powershell
   docker compose logs api --since 5m | Select-String "Vínculo"
   ```

## 4. Desvincular × vínculo pelo e-mail

Depende do túnel dos webhooks (ngrok no endereço de `WEBHOOK_BASE_URL`) e de o seu site mostrar o e-mail, como no roteiro da 010.

1. Desvincule a conta em **Minha conta**.
2. No Jira, crie uma tarefa no `KAN` com a label `issue-pilot`, atribuída a você, e espere um minuto.
3. Recarregue **Minha conta**.
   **Esperado:** você continua **sem** conta vinculada.
4. Edite no Jira o título de uma tarefa antiga sua e, depois de um minuto, confira:
   ```powershell
   q "select external_key, title, assignee_user_id is not null as com_responsavel from issues where tenant_id = $T order by updated_at desc limit 5"
   ```
   **Esperado:** o título novo e `com_responsavel = t` na tarefa antiga.
5. Vincule de novo e rode `/issue-pilot:list`.
   **Esperado:** a tarefa criada no passo 2 aparece.

## 5. Usuários e papéis

1. Com a conta de Tenant Admin, abra **Usuários e papéis**.
   **Esperado:** a coluna "Conta do Jira" mostra "Vinculada" ou "Não vinculada", sem o id, e o menu "Mais ações" não tem "Informar conta do Jira".
2. Desative um usuário de teste com a conta vinculada e confira com a consulta da preparação (passo 5).
   **Esperado:** `vinculada = f` para ele. Reative-o no fim.

## 6. Primeiros passos

1. Entre com uma conta **Developer**.
   **Esperado no Início:** "Primeiros passos" com três itens; "Vincular a conta do Jira" e "Instalar o plugin e fazer login no CLI" como "Feito" para quem já fez.
2. Clique **Marcar como feito** em "Conferir o repositório com /issue-pilot:doc".
   **Esperado:** com os três feitos, "Tudo pronto. Você já pode usar o Issue-Pilot."; ao recarregar, o bloco some.
3. Entre com uma conta **PO**.
   **Esperado:** só "Conferir os templates de tarefa" e "Conhecer Aprovações pendentes".
4. Clique **Dispensar** e recarregue.
   **Esperado:** a lista não volta para essa pessoa, e continua aparecendo para as outras.

## 7. Encerrar

1. Registre os resultados no `tasks.md` (ou me mande que eu registro).
2. Se não for mais usar o ambiente: `docker compose stop worker`, para o worker não varrer dados de teste.
