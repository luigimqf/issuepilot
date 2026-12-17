---
name: revisar
description: Como rodar e registrar um quality gate do Issue-Pilot (o que avaliar, severidades, evidência por referência e o registro do resultado). Use nos agentes test-runner, code-reviewer, security-auditor e acceptance-verifier.
---

# Rodar um quality gate

Os quatro gates avaliam o mesmo commit, e o servidor decide com os quatro resultados. Um resultado errado custa caro nos dois sentidos: aprovar o que está quebrado leva o problema ao dev, e reprovar sem motivo gasta uma iteração.

## O que avaliar

- O commit avaliado e a base vêm no texto do `start_quality_gates`. O que a branch mudou é `git diff <base>...<commit>`.
- Só conta o que a branch introduziu. Problema antigo vai como `info`, se ajudar quem revisa.
- Verifique de verdade: rode o comando, leia o código, abra o teste. Não conclua pelo nome de um arquivo nem por um comentário.

## Severidades

| Severidade | Quando |
|---|---|
| `critical` | Precisa ser corrigido antes do checkpoint 2 |
| `major` | Problema real que o dev precisa conhecer |
| `minor` | Melhoria pequena |
| `info` | Observação ou evidência |

O servidor recusa um resultado aprovado com achado `critical` na revisão de código e na segurança, e um critério de aceite sem evidência com resultado aprovado.

## Como escrever

- Resumo: uma ou duas frases com o resultado e o motivo. É o que o dev lê no terminal, no status e no comentário do Jira.
- Achado: o problema e onde está (`arquivo` e `line`). Diga o efeito, não só a regra.
- Referência, nunca código. O código do cliente não sai da máquina do dev, e o resultado é gravado no servidor.
- Sem segredos nem dados pessoais, nem mascarados por você.

## Registrar

- Uma chamada a `record_gate_result` por gate. A ferramenta preenche o commit, a iteração e a versão da spec.
- Se ela recusar por contradição, corrija o resultado ou os achados conforme o texto e registre de novo. Não mude a conclusão só para ser aceito.
- Se ela disser que há mudanças sem commit, o gate deixou arquivos para trás: remova só os que você criou e registre de novo.
- Se disser que o gate já foi registrado, pare: o resultado que vale é o primeiro.
- `error` é para quando a verificação não pôde rodar. Ele leva a tarefa ao dev na hora, então diga exatamente o que falta.
