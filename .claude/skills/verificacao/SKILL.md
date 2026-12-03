---
name: verificacao
description: Use ao terminar uma tarefa ou feature, antes de dizer que está pronto ou de abrir um PR, para conferir o trabalho contra a spec, os contratos e o CI.
---

# Verificação antes de declarar pronto

1. **Comandos** — rode, na ordem, os comandos de lint, typecheck, testes e testes de aceite listados no `AGENTS.md`. Todos precisam passar. Não desative nem enfraqueça testes.
2. **Spec** — abra `specs/features/<feature>/spec.md` e confira cada cenário: existe um teste que o cobre e ele passa? Algo foi implementado que não está na spec? Se sim, remova ou pergunte.
3. **Contrato** — rotas, payloads, códigos HTTP e formatos de erro batem com `contracts/openapi.yaml`? Mudanças de schema têm migração em `contracts/modelo-de-dados.md`?
4. **Interface** — se a feature tem tela, abra-a no navegador e compare com o mockup em `design/`. Confira os textos da tabela da spec e o layout em largura de celular.
5. **Higiene** — variáveis novas estão no `.env.example`? Nenhum segredo, log de dado pessoal ou `console.log` esquecido?
6. **Registro** — marque as tarefas em `tasks.md`, atualize o status da spec e acrescente ao `AGENTS.md` qualquer armadilha nova que você descobriu.

Reporte o resultado em poucas linhas: o que passou, o que falhou, o que ficou em aberto.
