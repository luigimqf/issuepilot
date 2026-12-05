# language: pt
# Fonte: specs/product.md (RF-004) e specs/features/003-projetos-repositorios/spec.md.
# Rodam com os adapters fake: ao conectar o GitHub, o fake semeia os repositórios acme/payments (CLAUDE.md
# válido), acme/legacy (sem CLAUDE.md), acme/web (sem "Exemplos de referência") e acme/checkout (válido).

Funcionalidade: Projetos e repositórios
  Como Tech Lead
  Quero criar projetos e vincular repositórios do GitHub
  Para que o Issue-Pilot saiba onde cada tarefa é implementada

  Contexto:
    Dado o tenant "Acme" com um usuário Tenant Admin

  Cenário: Criar projeto
    Dado que sou Tech Lead
    Quando crio o projeto "Pagamentos" com a chave Jira "PAG"
    Então vejo "Projeto criado."
    E o projeto aparece na lista

  Cenário: Nome duplicado
    Dado o projeto "Pagamentos"
    Quando crio outro projeto "Pagamentos"
    Então vejo "Já existe um projeto com este nome."

  Cenário: Chave Jira já usada
    Dado o projeto "Pagamentos" com a chave "PAG"
    Quando crio "Pagamentos 2" com a chave "PAG"
    Então vejo "Esta chave do Jira já está ligada ao projeto Pagamentos."

  Cenário: Vincular repositório com CLAUDE.md válido
    Dado o GitHub conectado e "acme/payments" com CLAUDE.md contendo as seções obrigatórias
    Quando vinculo "acme/payments" ao projeto "Pagamentos"
    Então o repositório aparece com o selo "CLAUDE.md válido"

  Cenário: Repositório sem CLAUDE.md
    Dado "acme/legacy" sem CLAUDE.md na raiz
    Quando vinculo "acme/legacy"
    Então o repositório aparece com "CLAUDE.md ausente" como pendência bloqueante

  Cenário: CLAUDE.md incompleto
    Dado "acme/web" com CLAUDE.md sem a seção de exemplos de referência
    Quando vinculo "acme/web"
    Então o repositório aparece com "CLAUDE.md incompleto: faltam Exemplos de referência"

  Cenário: Push corrige o CLAUDE.md
    Dado "acme/legacy" com "CLAUDE.md ausente"
    Quando alguém faz push de um CLAUDE.md válido no branch padrão
    Então o repositório passa a "CLAUDE.md válido" sem ação manual

  Cenário: Repositório já vinculado a outro projeto
    Dado "acme/payments" vinculado a "Pagamentos"
    Quando tento vinculá-lo a "Checkout"
    Então vejo "Este repositório já está vinculado ao projeto Pagamentos."

  Cenário: GitHub não conectado
    Dado que o GitHub não está conectado
    Quando abro "Vincular repositório"
    Então vejo "Conecte o GitHub para vincular repositórios." com link para Integrações

  Cenário: Developer vê só projetos com acesso
    Dado que sou Developer com papel só em "Pagamentos"
    Quando listo os projetos
    Então vejo apenas "Pagamentos"

  Cenário: Developer não cria projeto
    Dado que sou Developer
    Quando chamo POST /projects
    Então recebo 403 com code "FORBIDDEN"
