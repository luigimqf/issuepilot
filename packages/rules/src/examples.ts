// Regras de exemplo do documento de visão (contracts/modelo-de-dados.md › Dados iniciais), gravadas num
// tenant existente por `pnpm db:seed:rules --tenant <slug>`. Todas no escopo do tenant.

export interface ExampleRule {
  title: string;
  description: string;
  category: "compliance" | "security" | "architecture" | "code" | "business";
  severity: "blocker" | "warning" | "info";
}

export const EXAMPLE_RULES: readonly ExampleRule[] = [
  {
    title: "Nunca registrar dados pessoais em logs",
    description:
      "Logs, mensagens de erro e rastros não podem conter dados pessoais (CPF, e-mail, telefone, endereço) nem tokens. Registre identificadores internos no lugar.",
    category: "compliance",
    severity: "blocker",
  },
  {
    title: "Toda rota pública exige autenticação",
    description:
      "Toda rota exposta fora da rede interna confere a identidade de quem chama antes de executar. Exceções (health check, webhooks assinados) são declaradas explicitamente no código.",
    category: "security",
    severity: "blocker",
  },
  {
    title: "Migrações precisam ser reversíveis",
    description:
      "Toda migração de banco tem o script de reversão correspondente, testado no ambiente local. Migração destrutiva só entra com aprovação registrada.",
    category: "architecture",
    severity: "warning",
  },
];
