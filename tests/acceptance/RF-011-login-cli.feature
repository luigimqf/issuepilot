# language: pt
# Fonte: specs/product.md (RF-011) e specs/features/007-login-cli-mcp/spec.md.
# Os cenários de CLI falam com o MCP server real por stdio: "rodo /issue-pilot:<comando>" chama a ferramenta
# que o comando chamaria (login → login_start; list → list_issues; spec → save_spec). Sem papel declarado,
# o dev é Ana (ana@acme.com), Developer no tenant inteiro.
# "E, depois que confirmo…" da spec está sem a vírgula depois do "E": o Gherkin não a aceita na palavra-chave.
# O exemplo com "list_issues" depende da feature 010 (a ferramenta só é registrada na 007): fica pendente, e
# o isolamento por tenant é testado aqui com "get_rules" e "search_knowledge".

Funcionalidade: Login do CLI
  Como dev
  Quero autenticar o plugin no meu tenant e vincular o repositório local a um projeto
  Para usar a pipeline pelo Claude Code

  Contexto:
    Dado o tenant "Acme" com um usuário Tenant Admin

  Cenário: Login por device flow
    Quando rodo "/issue-pilot:login"
    Então vejo "Abra {verificationUri} e informe o código ABCD-1234."
    E depois que confirmo no console, vejo "Conectado a Acme como ana@acme.com."
    E um evento "cli_token.issued" é gravado

  Cenário: Repositório local vinculado
    Dado que o remote "origin" é "git@github.com:acme/payments.git" e "acme/payments" está vinculado a "Pagamentos"
    Quando o login termina
    Então vejo "Repositório vinculado ao projeto Pagamentos."

  Cenário: Repositório não vinculado
    Dado que o remote "origin" não está vinculado a nenhum projeto
    Quando o login termina
    Então vejo "Este repositório não está vinculado a nenhum projeto. Peça a um Tech Lead ou Admin para vinculá-lo no console."

  Cenário: Dev em mais de um tenant
    Dado que sou membro de "Acme" e "Globex"
    Quando confirmo o código no console
    Então escolho o tenant antes de confirmar e o token fica ligado ao tenant escolhido

  Cenário: Código expirado
    Dado que não confirmei o código em 10 minutos
    Então vejo "O código expirou. Rode /issue-pilot:login de novo."

  Cenário: Código inválido no console
    Quando informo "ZZZZ-0000" na tela de ativação
    Então vejo "Código inválido ou expirado."

  Cenário: Comando sem login
    Dado que não estou logado
    Quando rodo "/issue-pilot:list"
    Então vejo "Você não está conectado. Rode /issue-pilot:login."

  Cenário: Token revogado
    Dado que revoguei meu token no console
    Quando rodo qualquer comando
    Então vejo "Sua sessão foi encerrada. Rode /issue-pilot:login."

  Cenário: Tenant suspenso
    Dado que o tenant foi suspenso
    Quando rodo qualquer comando
    Então vejo "O acesso da empresa ao Issue-Pilot está suspenso. Fale com o administrador."

  Cenário: Auditor tenta comando de pipeline
    Dado que sou Auditor logado no CLI
    Quando rodo "/issue-pilot:spec --id PAG-42"
    Então vejo "Seu papel não permite executar a pipeline neste projeto."

  @depende-010 @fixme
  Cenário: MCP server aplica o tenant do token
    Dado um token de "Acme"
    Quando a ferramenta "list_issues" é chamada
    Então só tarefas de "Acme" são retornadas

  Cenário: MCP server aplica o tenant do token nas regras e na busca
    Dado um token de "Acme"
    E uma regra e um documento indexado em "Globex"
    Quando as ferramentas "get_rules" e "search_knowledge" são chamadas
    Então nada de "Globex" é retornado
