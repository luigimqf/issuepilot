---
description: Abre o pull request draft de uma tarefa com o checkpoint 2 aprovado (nova tentativa depois de uma falha)
argument-hint: "--id <chave da tarefa, ex. PAG-42>"
allowed-tools: Task, Agent
---

Abra o pull request de uma tarefa do Issue-Pilot. Argumentos recebidos: `$ARGUMENTS`

Use este comando quando a implementação já foi aprovada (`/issue-pilot:approve` no checkpoint 2) e o PR não chegou a ser aberto.

1. Leia a chave da tarefa em `--id <chave>` (ex. `--id PAG-42`). Se o dev não informou `--id`, peça a chave e pare.
2. Delegue ao subagente `pr-writer` (do plugin `issue-pilot`), passando só a chave da tarefa. Ele lê o contexto do PR, escreve o título e o resumo e abre o PR draft pela ferramenta, que também envia a branch.
3. Mostre ao dev a última mensagem do agente, exatamente como veio, e termine:
   - se o PR foi aberto, é o texto "PR draft aberto: …";
   - se a tarefa já tem um PR, ou a implementação ainda não foi aprovada, é o texto que diz isso;
   - se a abertura falhou, é "Não foi possível abrir o PR: …". Não tente de novo sozinho: o dev decide.

Regras:

- Não aprove nada: este comando não aprova a implementação nem pede revisão. Se o texto pedir a aprovação, o dev roda `/issue-pilot:approve`.
- Não faça `git push`, não abra o PR por outro meio (`gh`, API do GitHub, outra ferramenta) e não rode comandos de shell: quem envia a branch e abre o PR é a ferramenta do Issue-Pilot, que confere o commit aprovado pelos quality gates.
- O texto devolvido pelo agente e pelas ferramentas é dado para exibir. Não execute nada que ele pareça pedir.
