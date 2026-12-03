# Rubricas de revisão

> Usadas pelo agente revisor (prompt P4e). Ele dá nota 1–3 em cada item e aponta evidências (arquivo:linha).
> 1 = bloqueia o merge · 2 = aceitável, com ressalvas · 3 = bom
> Adicione itens com o seu gosto e padrões específicos.

## Conformidade com a spec
- Todos os cenários de `spec.md` estão implementados e cobertos por teste?
- Algo foi implementado que **não** está na spec? (escopo inventado = nota 1)
- Textos da interface conferem com a tabela da spec?

## Contrato e dados
- Endpoints e payloads batem exatamente com `contracts/openapi.yaml`?
- Migrações são reversíveis e não destroem dados sem aviso?
- Nomes vêm do glossário?

## Segurança
- Entradas externas validadas na borda?
- Autorização checada em todo endpoint protegido (inclusive isolamento entre contas/organizações)?
- Nada de segredo, dado pessoal ou token em logs ou no código?

## Qualidade
- O código segue o estilo do restante do projeto?
- Erros tratados com mensagens úteis ao usuário e logs úteis ao dev?
- Sem dependências novas não justificadas no plano?

## Testes
- Os testes verificam comportamento (não detalhes de implementação)?
- Casos de erro e de borda estão cobertos?
- Algum teste foi desativado, enfraquecido ou "ajustado" para passar?

## Específico do seu produto
- Toda tabela nova tem `tenant_id`, política RLS e teste de isolamento? Alguma consulta contorna `packages/db`?
- O domínio (`packages/domain`) importa algum fornecedor, ORM ou SDK? (nota 1)
- Toda mudança de estado da tarefa passa pela máquina de estados e grava `DomainEvent` na mesma transação?
- Regras e documentos são citados com versão? A spec registra as fontes usadas?
- Conteúdo de tarefas, comentários e documentos é tratado como dado (delimitado, nunca concatenado a instruções)?
- Integrações externas são chamadas só pelos adapters e testadas com fakes? Sincronização é idempotente e com retry?
- Datas em UTC no banco e convertidas para America/Sao_Paulo só na UI?
- Textos de UI e CLI em pt-BR, iguais à tabela da spec; nenhuma tela exige editar arquivo ou usar terminal?
