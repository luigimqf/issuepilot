# ADR-0015 — Aplicação de feedback pelo Claude Code do dev, via `save_spec`

- **Status:** aceita
- **Data:** 2026-12-14
- **Decisor:** Luigi

## Contexto

A feature 012 precisa transformar um feedback liberado em versão nova da spec em três situações:

- feedback aceito na hora, no checkpoint 1 (`spec_review`) ou no checkpoint 2 (`impl_review`);
- feedback recusado por conflito e depois liberado por override, aprovado no console por um Tech Lead ou Admin;
- feedback que muda o escopo, aprovado no console pelo PO.

Restrições já decididas: a spec é escrita pela IA no Claude Code do dev, e o backend só fornece contexto e guarda resultados (ADR-0002); os arquivos da spec vivem no repositório do dev e no backend, gravados pela ferramenta `save_spec` depois do 201 (ADR-0003); a validação de conflito roda no servidor, dentro do `save_spec` (ADR-0014). Na 011, o `save_spec` só grava com a tarefa em `spec_generating` e só faz `spec_generating → spec_review`.

Nas duas decisões do console não há Claude Code rodando: quem decide é outra pessoa, em outra hora. E a versão que aplica um feedback com override fere, por definição, a regra que o override liberou.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. A decisão só libera o feedback; o dev aplica depois, e toda versão nasce pelo `save_spec` | Mantém o ADR-0002 e o ADR-0003; um ponto só de gravação, com as mesmas conferências (conteúdo, veredito, hash, arquivos locais); nada de IA nova no servidor | A spec não muda no instante da decisão; depende de o dev rodar um comando; o `save_spec` ganha casos (CP2, override) |
| B. O servidor escreve a versão nova na hora da decisão | A spec muda no instante da aprovação, como a letra do cenário | Desfaz o ADR-0002: o servidor precisaria do contexto do repositório e de um agente de escrita; os arquivos locais do dev ficariam atrás sem ele saber |
| C. Rota própria para o delta do CP2, separada do `save_spec` | `save_spec` continua igual ao da 011 | Duplica as conferências de conteúdo, o veredito, o hash e a gravação dos arquivos; dois caminhos para a mesma tabela somente inserção |

## Decisão

Opção A.

- **Quem escreve.** Toda versão de spec é escrita pelo `spec-writer` no Claude Code do dev e salva por `POST /issues/{issueKey}/spec/versions` com o `feedbackId`. Um feedback gera no máximo uma versão, e cada versão aplica um feedback.
- **Decisões do console.** Aprovar um override grava `overridden`, o evento e o comentário, e a tarefa fica onde está. Aprovar uma mudança de escopo grava a decisão e devolve a tarefa a `ready` (com a DoR passando). Nenhuma das duas escreve spec. O `/issue-pilot:status` avisa o dev, e o contexto traz os feedbacks liberados e ainda sem versão (`IssueContext.pendingFeedback`).
- **Como o dev aplica.** Override: `/issue-pilot:feedback --id <id> --apply`. Mudança de escopo aprovada: o próximo `/issue-pilot:spec`, a partir de `ready`.
- **Checkpoint 1.** `POST /issues/{issueKey}/feedback` aceito faz `spec_review → spec_generating`; o `save_spec` volta a `spec_review`, como na 011. Se a sessão cair, valem a retomada e o prazo de 2 h da 011.
- **Checkpoint 2.** O feedback aceito não transiciona. O `save_spec` com o `feedbackId` de um feedback do CP2 aceita a tarefa em `impl_review`, grava a versão e faz `impl_review → implementing` na mesma transação. Essa transição sai da rota genérica. `specs.approved_version` não muda: o delta do CP2 não volta ao checkpoint 1.
- **Override × veredito.** Com o `feedbackId` de um feedback `overridden`, o `save_spec` desconsidera os conflitos com as versões de regra que têm override aprovado para aquele feedback (versão exata) e registra `overriddenRuleVersionIds` no evento `spec.version_created`. Outra regra, ou a mesma regra com versão nova, barra de novo.
- **Feedback que perdeu a vez.** Um feedback liberado só pode virar versão enquanto a tarefa está no checkpoint dele (ou em `ready`/`spec_generating`, na mudança de escopo aprovada). Se a tarefa seguiu adiante, ele fica só no histórico.

## Consequências

- **Positivas:** o servidor continua sem escrever spec e sem ver código; a versão que aplica um feedback passa pelas mesmas conferências de qualquer versão; os arquivos locais do dev e o backend continuam iguais; o override fica preso à versão exata da regra.
- **Negativas / riscos aceitos:** entre a decisão e o comando do dev, a spec ainda não reflete o feedback (o aviso no status cobre o intervalo); um override aprovado pode nunca ser aplicado se o dev seguir adiante; no CP2, a versão atual fica à frente da versão aprovada no CP1.
- **O que precisaria acontecer para revermos:** execução dos agentes no servidor (ADR-0002 revisto); exigência de que o delta do CP2 passe por nova aprovação do plano; overrides aprovados ficando sem aplicação com frequência em uso real.
