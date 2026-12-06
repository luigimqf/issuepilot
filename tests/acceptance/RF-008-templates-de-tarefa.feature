# language: pt
# Fonte: specs/product.md (RF-008) e specs/features/004-perfil-empresa-templates/spec.md.
# Os cenários sem papel declarado rodam como PO (quem gerencia os templates no PRD).

Funcionalidade: Templates de tarefa
  Como PO
  Quero definir, por tipo de tarefa, os campos que a tarefa precisa trazer
  Para que as tarefas cheguem completas

  Contexto:
    Dado o tenant "Acme" com um usuário Tenant Admin

  Cenário: Criar template de bug
    Dado que sou PO
    Quando crio o template "bug" com os campos obrigatórios "Passos para reproduzir", "Resultado esperado" e "Critérios de aceite"
    Então vejo "Template salvo."
    E o template fica na versão 1

  Cenário: Editar template gera nova versão
    Dado o template "bug" na versão 1
    Quando torno "Ambiente" obrigatório
    Então o template passa para a versão 2

  Cenário: Template sem campos
    Quando tento salvar um template sem nenhum campo
    Então vejo "Adicione ao menos um campo."

  Cenário: Chaves de campo repetidas
    Quando adiciono dois campos com a chave "criterios_aceite"
    Então vejo "Cada campo precisa de uma chave única."

  Cenário: Template duplicado para o mesmo tipo e escopo
    Dado um template "bug" no tenant
    Quando crio outro template "bug" no tenant
    Então vejo "Já existe um template para Bug neste escopo. Edite o existente."

  Cenário: Copiar modelo
    Dado o template "bug" com os campos "Passos para reproduzir" e "Critérios de aceite"
    Quando clico em "Copiar modelo"
    Então o texto copiado tem as seções "## Passos para reproduzir" e "## Critérios de aceite"
    E vejo "Modelo copiado. Cole na descrição da tarefa no Jira."

  Cenário: Developer não edita templates
    Dado que sou Developer
    Quando chamo POST /issue-templates
    Então recebo 403 com code "FORBIDDEN"
