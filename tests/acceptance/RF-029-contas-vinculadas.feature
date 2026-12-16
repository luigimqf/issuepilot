# language: pt
# Fonte: specs/product.md (RF-029) e specs/features/016-conta-jira-primeiros-passos/spec.md.
# O login na Atlassian é o do adapter fake: a URL de autorização aponta direto para a volta, e o `code` escolhe a
# conta (`fake-link-ok.<conta>`) ou o cenário.

Funcionalidade: Vincular a própria conta do Jira
  Como usuário
  Quero vincular eu mesmo a minha conta do Jira
  Para minhas tarefas aparecerem sem depender de um Admin

  Contexto:
    Dado o tenant "Acme" com um projeto "Pagamentos"

  Cenário: Developer vincula a conta
    Dado que sou Developer
    E o Jira da empresa está conectado, com a tarefa "PAG-60" atribuída à minha conta
    Quando abro "Minha conta", clico em "Vincular conta do Jira" e autorizo na Atlassian
    Então vejo "Conta do Jira vinculada." e o nome da conta
    E a tarefa "PAG-60" aparece no meu /issue-pilot:list

  Cenário: Conta de outro site
    Dado que sou Developer
    E o Jira da empresa está conectado
    Quando autorizo na Atlassian com uma conta que não existe no site da empresa
    Então em "Minha conta" vejo "Esta conta não faz parte do Jira conectado à empresa. Entre na Atlassian com a conta que você usa no trabalho."
    E continuo sem conta do Jira vinculada

  Cenário: Conta já vinculada a outra pessoa
    Dado que sou Developer
    E o Jira da empresa está conectado
    E outro usuário do tenant já vinculou a conta "acc-compartilhada"
    Quando autorizo na Atlassian com a conta "acc-compartilhada"
    Então em "Minha conta" vejo "Esta conta do Jira já está vinculada a outro usuário."
    E continuo sem conta do Jira vinculada

  Cenário: Usuário cancela na Atlassian
    Dado que sou Developer
    E o Jira da empresa está conectado
    Quando cancelo a autorização na Atlassian
    Então em "Minha conta" vejo "Vínculo cancelado. Nada foi alterado."
    E continuo sem conta do Jira vinculada

  Cenário: Jira não conectado
    Dado que sou Developer
    Quando abro a tela Minha conta
    Então em "Minha conta" vejo "O Jira ainda não está conectado. Um Admin precisa conectá-lo em Integrações."
    E o botão "Vincular conta do Jira" está desativado

  Cenário: Trocar a conta
    Dado que sou Developer
    E o Jira da empresa está conectado
    E que tenho a conta "acc-antiga" vinculada
    Quando clico em "Trocar conta" na tela Minha conta e autorizo com a conta "acc-nova"
    Então a conta "acc-nova" substitui a anterior

  Cenário: Desvincular
    Dado que sou Developer
    E o Jira da empresa está conectado
    E que tenho a conta "acc-minha" vinculada
    Quando clico em "Desvincular" na tela Minha conta e confirmo
    Então em "Minha conta" vejo "Conta do Jira desvinculada."
    E o meu /issue-pilot:list avisa que falta o vínculo

  Cenário: Desvincular mantém o responsável
    Dado que sou Developer
    E o Jira da empresa está conectado, com a tarefa "PAG-42" atribuída à minha conta
    E que tenho essa conta vinculada e sou responsável por "PAG-42"
    Quando desvinculo a conta e "PAG-42" é lida de novo no Jira, com o mesmo responsável
    Então continuo responsável por "PAG-42"
    E o meu /issue-pilot:list não importa tarefas do Jira, mostra "PAG-42" e avisa que falta o vínculo

  Cenário: Quem desvincula não é vinculado de novo pelo e-mail
    Dado que sou Developer
    E o Jira da empresa está conectado
    E que desvinculei a minha conta e o Jira expõe o meu e-mail
    Quando uma tarefa atribuída a mim entra na pipeline
    Então continuo sem conta do Jira vinculada
    E posso vincular de novo em "Minha conta"

  Cenário: Admin não informa conta de ninguém
    Dado que sou Tenant Admin
    E o Jira da empresa está conectado
    E Ana com a conta do Jira vinculada e Bia sem vínculo
    Quando abro a tela Usuários e papéis
    Então vejo se cada uma tem a conta do Jira vinculada, sem poder editá-la
    E um PATCH de usuário com a conta do Jira é recusado com 400

  Cenário: Desativar solta os vínculos
    Dado que sou Tenant Admin
    E o Jira da empresa está conectado
    E Ana com a conta do Jira vinculada e Bia sem vínculo
    Quando o Tenant Admin desativa Ana
    Então a conta deixa de estar vinculada a Ana e Bia pode vinculá-la

  Cenário: Volta forjada
    Dado que sou Developer
    E o Jira da empresa está conectado
    Quando chego à volta da autorização sem o estado emitido para a minha sessão
    Então em "Minha conta" vejo "Não foi possível vincular a conta do Jira. Tente de novo."
    E continuo sem conta do Jira vinculada

  Cenário: Aviso do CLI aponta para a tela
    Dado que sou Developer
    E o Jira da empresa está conectado
    Quando rodo "/issue-pilot:list" logado no CLI e sem conta vinculada
    Então o CLI mostra "Sua conta do Jira ainda não está vinculada. Vincule em {APP_URL}/minha-conta."
