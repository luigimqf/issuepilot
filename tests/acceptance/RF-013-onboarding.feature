# language: pt
# Fonte: specs/product.md (RF-013) e specs/features/008-saude-configuracao/spec.md.
# O assistente aparece na tela Início para quem tem `users.manage`, enquanto `tenants.onboarding_step` não é
# `done`. "Concluí" uma etapa = a etapa foi gravada (`PATCH /tenant`), como o botão do assistente faz.

Funcionalidade: Onboarding guiado
  Como Tenant Admin no primeiro acesso
  Quero um passo a passo para configurar a empresa
  Para não precisar saber o que vem antes

  Cenário: Onboarding no primeiro acesso
    Dado um tenant recém-criado
    Quando o Tenant Admin entra pela primeira vez
    Então vê o assistente na etapa "Dados da empresa"

  Cenário: Retomar onboarding
    Dado um tenant recém-criado
    E que concluí "Dados da empresa" e "Integrações"
    Quando volto ao console
    Então o assistente abre em "Usuários"
