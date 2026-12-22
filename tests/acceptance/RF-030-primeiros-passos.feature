# language: pt
# Fonte: specs/product.md (RF-030) e specs/features/016-conta-jira-primeiros-passos/spec.md.

Funcionalidade: Primeiros passos por papel
  Como usuário no primeiro acesso
  Quero ver o que preciso fazer, conforme o que posso fazer no Issue-Pilot
  Para começar sem depender de explicação

  Contexto:
    Dado o tenant "Acme" com um projeto "Pagamentos"

  Cenário: Developer no primeiro acesso
    Dado que sou Developer
    Quando abro o Início
    Então vejo os primeiros passos:
      | Vincular a conta do Jira                    |
      | Instalar o plugin e fazer login no CLI      |
      | Conferir o repositório com /issue-pilot:doc |

  Cenário: Tech Lead no primeiro acesso
    Dado que sou Tech Lead
    Quando abro o Início
    Então vejo os primeiros passos:
      | Vincular a conta do Jira                    |
      | Instalar o plugin e fazer login no CLI      |
      | Conferir o repositório com /issue-pilot:doc |
      | Conhecer as regras do projeto               |
      | Conferir os templates de tarefa             |
      | Conhecer Aprovações pendentes               |
      | Conhecer a Auditoria                        |

  Cenário: PO no primeiro acesso
    Dado que sou PO
    Quando abro o Início
    Então vejo os primeiros passos:
      | Conferir os templates de tarefa |
      | Conhecer Aprovações pendentes   |

  # Feature 015 (pendência da 016, P4): o Auditor ganhou um passo; Tech Lead e Tenant Admin também o veem.
  Cenário: Auditor no primeiro acesso
    Dado que sou Auditor no console
    Quando abro o Início
    Então vejo os primeiros passos:
      | Conhecer a Auditoria |

  Cenário: Passo feito fica marcado
    Dado que sou Developer
    E o Jira da empresa está conectado
    E que tenho a conta "acc-minha" vinculada
    Quando abro o Início
    Então o passo "Vincular a conta do Jira" aparece como feito
    E o passo "Instalar o plugin e fazer login no CLI" aparece como pendente

  Cenário: Dispensar
    Dado que sou Developer
    Quando abro o Início
    E dispenso os primeiros passos
    Então a lista não aparece mais para mim

  Cenário: Tenant Admin durante o onboarding
    Dado que sou Tenant Admin
    Quando abro o Início
    Então vejo o assistente de onboarding, e não os primeiros passos

  Cenário: Tenant Admin depois do onboarding
    Dado que sou Tenant Admin
    E o onboarding do tenant terminou
    Quando abro o Início
    Então vejo os primeiros passos:
      | Conhecer as regras do projeto   |
      | Conferir os templates de tarefa |
      | Conhecer Aprovações pendentes   |
      | Conhecer a Auditoria            |

  Cenário: Usuário com mais de um papel
    Dado que sou Tech Lead e PO
    Quando abro o Início
    Então vejo os primeiros passos:
      | Vincular a conta do Jira                    |
      | Instalar o plugin e fazer login no CLI      |
      | Conferir o repositório com /issue-pilot:doc |
      | Conhecer as regras do projeto               |
      | Conferir os templates de tarefa             |
      | Conhecer Aprovações pendentes               |
      | Conhecer a Auditoria                        |
