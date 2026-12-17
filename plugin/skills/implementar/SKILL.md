---
name: implementar
description: Como implementar o plano de uma tarefa do Issue-Pilot (delta, teste antes, um commit por tarefa, reversão e correção de achados). Use ao executar o plano com o agente implementer.
---

# Implementar o plano de uma tarefa

A spec foi aprovada pelo dev: ela diz o que construir. O `CLAUDE.md` do repositório diz como. O seu trabalho é executar o plano, tarefa por tarefa, de um jeito que os quality gates e o dev consigam conferir.

## Só o delta

- O bloco `delta` traz tudo o que falta: tarefas a implementar e tarefas a reverter. O que não está nele já foi feito.
- Não melhore, reorganize nem reformate o que a tarefa não pede. Diff pequeno é mais fácil de revisar e de reverter.
- Arquivo de uma tarefa concluída só muda se o delta depende disso.

## Cada tarefa

1. Leia a descrição, os critérios que ela cobre e os testes esperados.
2. Ache no repositório um exemplo parecido (a seção "Exemplos de referência" do `CLAUDE.md` aponta bons) e siga o mesmo formato.
3. Escreva o teste e veja-o falhar pelo motivo certo. O nome do teste deve deixar claro o comportamento: o gate de critérios procura por ele.
4. Implemente o mínimo para o teste passar.
5. Rode os testes da parte que você mudou.
6. Faça o commit e marque a tarefa com `complete_plan_task`.

## Commits

- Um por tarefa do plano, na convenção do projeto, com o código da tarefa na mensagem (ex. `feat: rota do QR Code (T-1)`).
- O primeiro commit da branch leva os arquivos de `.issue-pilot/specs/<chave>/`.
- Sem commit de rascunho, sem reescrever o que já foi registrado: o commit é a prova de que a tarefa foi feita.

## Reverter uma tarefa

- `git revert <commit>` resolve quando o commit é só daquela tarefa e nada depois depende dele. Se houver conflito, desfaça à mão.
- Antes, veja o que as outras tarefas usam daquele código. O que ainda é usado fica.
- Rode a suíte depois: a reversão não pode quebrar o que continua valendo.

## Corrigir achados dos quality gates

- Trate todos os achados da iteração de uma vez. Cada iteração conta para o limite da empresa.
- Corrija a causa. Teste que falha aponta para um problema no código até prova em contrário; só mude o teste se ele contraria a spec.
- Critério sem evidência pede um teste, não um comentário.
- Segredo num commit da branch: tirar do arquivo não basta, porque ele continua no histórico. Pare e avise o dev: o segredo precisa ser trocado, e o histórico, reescrito por ele.
- Achado que você acha errado: não contorne. Explique na mensagem final.

## Quando parar

Pare e diga o motivo, sem inventar uma saída, se a spec contradiz o código ou a si mesma, se falta acesso ou ferramenta, ou se a única forma de seguir fere o `CLAUDE.md` ou uma regra da empresa.
