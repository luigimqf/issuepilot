# Design

O agente segue o que está aqui. Quanto mais concreta a referência, menos ele inventa:

**HTML/código** > link do Figma > screenshot > descrição em texto

## Telas

Console web (o dev usa só o CLI). Princípios de UX: nenhuma configuração exige editar arquivo ou rodar comando; linguagem de negócio ("Conectar Jira", não "token e escopo") com ajuda contextual em cada campo; assistentes passo a passo; cada tela mostra só o que o papel pode ver e alterar.

| Tela | Arquivo | Requisitos | Status |
|---|---|---|---|
| Início / Saúde da configuração | `design/telas/saude-da-configuracao.html` | RF-012 | aprovado e implementado (feature 008) |
| Início / Primeiros passos | `design/telas/inicio.html` | RF-030 | aprovado e implementado (feature 016; acima da saudação ou da Saúde) |
| Onboarding guiado | `design/telas/onboarding.html` | RF-013 | aprovado e implementado (feature 008; fica no topo da tela Início) |
| Perfil da empresa | `design/telas/perfil-da-empresa.html` | RF-007 | aprovado e implementado (feature 004) |
| Usuários e papéis (com Configurações da pipeline) | `design/telas/usuarios-e-papeis.html` | RF-003 | aprovado e implementado (feature 001; ação "Dispositivos" na 007; conta do Jira só leitura na 016) |
| Integrações | `design/telas/integracoes.html` | RF-005 | aprovado (feature 002) |
| Mapeamento de status | `design/telas/mapeamento-de-status.html` | RF-006 | aprovado e implementado (feature 002; seletor de projeto na 003) |
| Templates de tarefa | `design/telas/templates-de-tarefa.html` | RF-008 | aprovado e implementado (feature 004) |
| Regras | `design/telas/regras.html` | RF-009 | aprovado e implementado (feature 005) |
| Base de conhecimento | `design/telas/base-de-conhecimento.html` | RF-010 | aprovado e implementado (feature 006) |
| Projetos e repositórios (com perfil do projeto) | `design/telas/projetos.html` | RF-004, RF-007 | aprovado e implementado (feature 003; perfil do projeto e dos repositórios na 004) |
| Aprovações pendentes (overrides + mudanças de escopo) | `design/telas/aprovacoes-pendentes.html` | RF-019, RF-020 | aprovado (feature 012) |
| Auditoria | `design/telas/auditoria.html` | RF-025 | aprovado em 2026-12-21, com o filtro "Tipo de evento" como campo de busca (feature 015) |
| Ativar CLI (código do device flow) | `design/telas/ativar-cli.html` | RF-011 | aprovado e implementado (feature 007) |
| Meus dispositivos (tokens de CLI) | `design/telas/meus-dispositivos.html` | RF-011 | aprovado e implementado (feature 007) |
| Minha conta (contas vinculadas) | `design/telas/minha-conta.html` | RF-029 | aprovado e implementado (feature 016) |

Fora do MVP: Pipeline (só leitura) e Analytics.

Coloque os mockups em `design/telas/`. Cada feature com tela cria o mockup HTML na primeira tarefa da fase de frontend, a partir dos textos da tabela da spec, e você aprova antes da implementação.

## Direção visual

- **Personalidade:** sóbria e confiável: ferramenta B2B de trabalho, densa mas calma, sem ilustrações decorativas.
- **Referências:** Linear (densidade e navegação lateral), dashboard da Vercel (tabelas, estados vazios, selos de status).
- **Biblioteca de componentes:** shadcn/ui (Radix + Tailwind), ícones Lucide.
- **Modo escuro:** sim; segue a preferência do sistema, com alternância manual (`colorDark` em `tokens.json`).
- **Prioridade de tela:** desktop primeiro (console administrativo).

Cores, fontes e espaçamentos ficam em `tokens.json`.
