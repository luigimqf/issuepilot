// Tokens de injeção de dependência da infraestrutura (fornecedores entram só por interface).

export const APP_CONFIG = Symbol("APP_CONFIG");
/** `DbClient` de @issue-pilot/db (conexão app_user). */
export const DB_CLIENT = Symbol("DB_CLIENT");
/** `IdentityProvider` de @issue-pilot/integrations (WorkOS ou fake). */
export const IDENTITY_PROVIDER = Symbol("IDENTITY_PROVIDER");
/** `IntegrationProviders` de @issue-pilot/integrations (Jira/GitHub ou fakes). */
export const INTEGRATION_PROVIDERS = Symbol("INTEGRATION_PROVIDERS");
/** `CredentialVault` (envelope encryption das credenciais de integração). */
export const CREDENTIAL_VAULT = Symbol("CREDENTIAL_VAULT");
/** Cliente Redis (ioredis), conexão sob demanda. */
export const REDIS = Symbol("REDIS");
/** `RuleConsistencyQueue`: fila da checagem de consistência regra × regra (BullMQ; fake nos testes). */
export const RULE_CONSISTENCY_QUEUE = Symbol("RULE_CONSISTENCY_QUEUE");
/** `KnowledgeServices` de @issue-pilot/knowledge: storage dos documentos e embedder da busca (ADR-0009). */
export const KNOWLEDGE_SERVICES = Symbol("KNOWLEDGE_SERVICES");
/** `KnowledgeIngestionQueue`: fila da ingestão de documentos (BullMQ; fake nos testes). */
export const KNOWLEDGE_INGESTION_QUEUE = Symbol("KNOWLEDGE_INGESTION_QUEUE");
/** `ClaudeMdConsistencyQueue`: fila da checagem `CLAUDE.md` × regra (feature 008; BullMQ; fake nos testes). */
export const CLAUDE_MD_CONSISTENCY_QUEUE = Symbol("CLAUDE_MD_CONSISTENCY_QUEUE");
/** `WorkflowQueue`: sincronização com o issue tracker, comentários e webhooks (feature 009; fake nos testes). */
export const WORKFLOW_QUEUE = Symbol("WORKFLOW_QUEUE");
