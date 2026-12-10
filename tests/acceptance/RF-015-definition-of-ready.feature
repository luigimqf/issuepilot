# language: pt
# Fonte: specs/product.md (RF-015) e specs/features/010-listagem-dor/spec.md.
# O Jira é o fake com a pasta compartilhada (INTEGRATIONS_FAKE_DIR): "o PO cria/edita" grava a tarefa no fake
# e entrega o webhook assinado em POST /webhooks/jira; o worker do e2e relê a tarefa e decide a entrada.
# O Contexto traz o que a spec põe em cada cenário: tenant Acme com o Jira conectado, o projeto "Pagamentos"
# mapeado ao projeto PAG e o template "feature" com os três obrigatórios.

Funcionalidade: Definition of Ready
  Como PO
  Quero saber na hora o que falta na minha tarefa
  Para não descobrir isso quando o dev já começou

  Contexto:
    Dado o projeto "Pagamentos" mapeado ao projeto "PAG" do Jira
    E o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"

  Cenário: Tarefa sem a label não entra
    Quando o PO cria "PAG-40" sem a label "issue-pilot"
    Então "PAG-40" não entra na pipeline e nenhum comentário é feito

  Cenário: Label adicionada depois
    Dado "PAG-40" sem a label
    Quando o PO adiciona a label "issue-pilot"
    Então a DoR roda e "PAG-40" entra em "ready" ou "needs_info"

  Cenário: Tarefa completa fica pronta
    Quando o PO cria "PAG-42" do tipo feature, com a label "issue-pilot" e as três seções preenchidas na descrição
    Então "PAG-42" entra na pipeline em "ready"
    E um evento "issue.dor_validated" é gravado

  Cenário: Tarefa incompleta volta ao PO
    Quando o PO cria "PAG-43" do tipo feature sem "Critérios de aceite"
    Então "PAG-43" fica em "needs_info"
    E um comentário no Jira diz "Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: Critérios de aceite."

  Cenário: PO completa a tarefa
    Dado "PAG-43" em "needs_info"
    Quando o PO preenche "Critérios de aceite" no Jira
    Então "PAG-43" vai para "ready"

  Cenário: Tipo sem template
    Dado que não há template para "spike"
    Quando o PO cria "PAG-44" do tipo spike
    Então "PAG-44" fica em "needs_info" com o comentário "Não há template configurado para Spike. Fale com o PO responsável pelos templates."
