---
name: escrever-spec
description: Como escrever a spec e o plano de uma tarefa do Issue-Pilot (as cinco seções, critérios AC-n, tarefas T-n, citações e deltas). Use ao gerar ou regenerar uma spec com o agente spec-writer.
---

# Escrever a spec de uma tarefa

A spec é o que o dev revisa antes de qualquer código e o que a implementação vai seguir. Ela precisa ser curta, concreta e verificável.

## As cinco seções

O `spec.md` tem estas seções, com estes títulos, nesta ordem. O servidor recusa a versão se faltar alguma.

1. **Contexto**: o problema em poucas linhas e os critérios de aceite.
2. **Regras aplicáveis**: as regras e os trechos da base de conhecimento que valem para esta tarefa.
3. **Design técnico**: o que muda e onde.
4. **Plano**: as tarefas de implementação.
5. **Histórico**: uma linha por versão.

O modelo completo está em `templates/spec.md.template`, na pasta do plugin.

## Critérios de aceite (`AC-n`)

- Vêm da tarefa (a seção "Critérios de aceite" e o que a descrição exige). Não invente escopo.
- Um comportamento por critério, escrito de forma que um teste consiga dizer se passou.
- Numere em sequência: `AC-1`, `AC-2`… Numa nova versão, mantenha os números dos critérios que continuam.
- Se a tarefa está vaga a ponto de não dar para escrever critérios verificáveis, escreva o que dá e registre a dúvida no Contexto. Não preencha a lacuna com suposição.

## Regras aplicáveis

- Liste só as regras que tocam o que será feito, cada uma com título e versão: `"Nunca registrar dados pessoais em logs" (v3)`.
- Trecho da base de conhecimento: documento e versão, `"politica-lgpd.pdf" · versão 2`.
- Diga em uma linha como a spec atende cada regra.
- Pedido da tarefa que contraria uma regra não entra no design. Registre aqui que não foi atendido e por quê.
- Os ids das versões citadas vão no `save_spec` (`ruleVersionIds` e `documentVersionIds`).

## Design técnico

- Siga o `CLAUDE.md` do repositório: arquitetura, nomes, bibliotecas aprovadas, comandos.
- Cite caminhos reais (`apps/api/src/...`), não pastas imaginadas.
- Diga o que muda no contrato, no banco e nos testes, quando mudar.
- Sem código colado: o código é da implementação.

## Plano (`T-n`)

- Tarefas pequenas, na ordem de execução. Cada uma com: o que fazer, os critérios que cobre e os testes esperados.
- Todo critério é coberto por ao menos uma tarefa. O servidor confere.
- No `save_spec`, cada tarefa nova vai com `action: "add"`, a descrição, os critérios (`coversAcceptanceCriteria`) e os testes esperados (`expectedTests`). O servidor recusa a tarefa nova sem algum deles.

## Nova versão sobre uma spec que já existe (delta)

- Não refaça do zero. Parta do texto atual e mude só o necessário.
- Tarefa que deixou de valer: `action: "invalidate"`. Ela continua no histórico.
- Tarefa nova: código novo, maior que todos os já usados. Código nunca é reaproveitado, nem o de tarefa invalidada.
- Tarefa que continua: não precisa ser enviada (ou vai com `action: "keep"`).
- Acrescente a linha da versão no Histórico, dizendo o que mudou.

## Antes de salvar

- Confira com `check_rule_conflict`, enviando a spec, os critérios e as mudanças do plano, e corrija o que o servidor apontar. As tarefas do plano também passam pelo veredito.
- Envie ao `save_spec` exatamente o que foi conferido.
- Não grave os arquivos: quem grava `.issue-pilot/specs/<chave>/spec.md` e `plan.json` é o `save_spec`.
