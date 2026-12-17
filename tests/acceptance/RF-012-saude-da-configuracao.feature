# language: pt
# Fonte: specs/product.md (RF-012; cenários de saúde de RF-007 e RF-008) e
# specs/features/008-saude-configuracao/spec.md.
# Os cenários de CLI falam com o MCP server real por stdio: "rodo /issue-pilot:doc" chama `get_config_health`
# e aceitar o rascunho chama `create_claude_md_draft` (no Claude Code, quem preenche o template é o modelo do
# dev; aqui o teste envia o template do plugin). Sem papel declarado, o dev é Ana, Developer no tenant inteiro.
# "Pendência bloqueante impede spec e dev" (feature 011): o `/issue-pilot:spec` para no `get_issue_context`,
# que recusa com 422 (`GET /issues/{key}/context`). O `/issue-pilot:dev` (feature 013) começa pela mesma
# ferramenta.
# "Item" nos cenários é o grupo de checagens (ex. "CLAUDE.md" = "CLAUDE.md do projeto").

Funcionalidade: Saúde da configuração
  Como dev
  Quero rodar /issue-pilot:doc e saber o que falta e como resolver
  Para deixar o projeto pronto para a pipeline

  Contexto:
    Dado o tenant "Acme" com um usuário Tenant Admin

  Cenário: Tudo configurado
    Dado um projeto com integrações, mapeamento, perfil, regras, templates e CLAUDE.md válidos
    Quando rodo "/issue-pilot:doc"
    Então vejo todas as checagens como "ok"
    E a mensagem "Tudo pronto. Rode /issue-pilot:list para ver suas tarefas."

  Cenário: Ordem de prioridade
    Dado que faltam o CLAUDE.md (bloqueante) e um template de "spike" (aviso)
    Quando rodo "/issue-pilot:doc"
    Então o CLAUDE.md aparece antes do template, cada um com o próximo passo

  Cenário: Pendência bloqueante impede spec e dev
    Dado que o repositório não tem CLAUDE.md
    Quando rodo "/issue-pilot:spec --id PAG-42"
    Então vejo "Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver."
    Quando rodo "/issue-pilot:dev --id PAG-42"
    Então vejo "Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver."

  Cenário: Gerar rascunho do CLAUDE.md
    Dado que o repositório não tem CLAUDE.md
    Quando rodo "/issue-pilot:doc" e aceito "Gerar rascunho do CLAUDE.md"
    Então o arquivo CLAUDE.md é criado com as seções obrigatórias do template, sem commit
    E vejo "Rascunho criado em CLAUDE.md. Peça ao Tech Lead para revisar e fazer o commit."

  Cenário: CLAUDE.md em conflito com regra
    Dado a regra blocker "Toda rota pública exige autenticação"
    E um CLAUDE.md que diz "rotas de /public não exigem autenticação"
    Quando a checagem roda
    Então o item "CLAUDE.md" aparece como "aviso" citando a regra e a versão (vindo de consistency_findings)

  Cenário: Comando do perfil não executável
    Dado o perfil com teste "pnpm test" num repositório sem pnpm
    Quando rodo "/issue-pilot:doc"
    Então o item "Perfil do projeto" aparece como "aviso": "O comando de teste não pôde ser executado: pnpm não encontrado."

  Cenário: Plugin incompatível
    Dado um plugin numa versão fora da faixa suportada pela API
    Quando rodo "/issue-pilot:doc"
    Então vejo "Atualize o plugin Issue-Pilot para a versão {mínima} ou superior." como bloqueante

  Cenário: Mesmas checagens no console
    Dado que sou Tech Lead
    Quando abro "Saúde da configuração"
    Então vejo as mesmas checagens do serviço, com o botão "Resolver" em cada item pendente

  Cenário: PO não vê a saúde
    Dado que sou PO
    Quando chamo GET /config-health
    Então recebo 403 com code "FORBIDDEN"

  # RF-007
  Cenário: Comando de teste ausente
    Dado o projeto "Pagamentos" sem comando de teste
    Quando a Saúde da configuração roda
    Então o item "Perfil do projeto" aparece como "faltando"

  # RF-008
  Cenário: Tipo sem template
    Dado que não existe template para "spike"
    Quando a Saúde da configuração roda
    Então o item "Templates de tarefa" aparece como "aviso" citando "Spike"
