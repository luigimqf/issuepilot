---
name: nova-feature
description: Use quando o usuário pedir para começar, planejar ou implementar uma feature nova, para seguir o fluxo spec → plano → tarefas → código com aprovação entre as etapas.
---

# Fluxo de uma feature nova

Nunca pule etapas e não avance sem aprovação explícita do usuário entre elas.

1. **Preparar** — copie `specs/features/_template/` para `specs/features/NNN-nome/` (NNN = próximo número livre). Identifique os requisitos do `specs/product.md` que a feature cobre.
2. **Spec** — preencha `spec.md` a partir do PRD, do glossário e dos mockups. O que não estiver decidido vai para "Perguntas em aberto". Apresente a spec e as perguntas. **Pare e aguarde aprovação.**
3. **Plano** — escreva `plan.md` seguindo `specs/constitution.md`. Destaque mudanças de contrato, dependências novas e decisões que merecem ADR. **Pare e aguarde aprovação.**
4. **Tarefas** — escreva `tasks.md`: contratos e testes de aceite falhando primeiro, depois backend, frontend e fechamento. Cada tarefa com sua verificação.
5. **Execução** — implemente tarefa a tarefa com teste antes. Ambiguidade encontrada = pare e pergunte.
6. **Fechamento** — use a skill `verificacao`. Etapas manuais do usuário vão num `roteiro-manual.md` temporário na pasta da feature: ele nunca é commitado (está no `.gitignore`); o resultado de cada passo vai para o Registro de `tasks.md`. Sugira ao usuário uma revisão independente em sessão nova (prompt P4e de `PROMPTS.md`).
