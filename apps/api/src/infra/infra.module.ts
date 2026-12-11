import {
  Global,
  Inject,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { createDbClient, type DbClient } from "@issue-pilot/db";
import {
  createIdentityProvider,
  createIntegrationProviders,
  CredentialVault,
  LazyMasterKeyProvider,
  type IdentityProvider,
  type IntegrationProviders,
} from "@issue-pilot/integrations";
import { createKnowledgeServices, type KnowledgeServices } from "@issue-pilot/knowledge";
import { Redis } from "ioredis";
import { RateLimiter } from "../common/rate-limit/rate-limiter.js";
import { loadConfig, type AppConfig } from "../config.js";
import {
  BullClaudeMdConsistencyQueue,
  BullKnowledgeIngestionQueue,
  BullRuleConsistencyQueue,
  BullWorkflowQueue,
  type ClaudeMdConsistencyQueue,
  type KnowledgeIngestionQueue,
  type RuleConsistencyQueue,
  type WorkflowQueue,
} from "./queues.js";
import {
  APP_CONFIG,
  CLAUDE_MD_CONSISTENCY_QUEUE,
  CREDENTIAL_VAULT,
  DB_CLIENT,
  IDENTITY_PROVIDER,
  INTEGRATION_PROVIDERS,
  KNOWLEDGE_INGESTION_QUEUE,
  KNOWLEDGE_SERVICES,
  REDIS,
  RULE_CONSISTENCY_QUEUE,
  WORKFLOW_QUEUE,
} from "./tokens.js";

/** Dependências substituíveis (testes injetam os fakes, o próprio DbClient e o Redis). */
export interface InfraOverrides {
  /** Ajustes sobre a configuração do ambiente (testes: limites, intervalo do device flow). */
  config?: (config: AppConfig) => AppConfig;
  identityProvider?: IdentityProvider;
  integrations?: IntegrationProviders;
  db?: DbClient;
  redis?: Redis;
  ruleConsistencyQueue?: RuleConsistencyQueue;
  knowledge?: KnowledgeServices;
  knowledgeIngestionQueue?: KnowledgeIngestionQueue;
  claudeMdConsistencyQueue?: ClaudeMdConsistencyQueue;
  workflowQueue?: WorkflowQueue;
}

class InfraLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly owned: { db: boolean; redis: boolean },
    private readonly queue: RuleConsistencyQueue,
    private readonly knowledgeQueue: KnowledgeIngestionQueue,
    private readonly claudeMdQueue: ClaudeMdConsistencyQueue,
    private readonly workflowQueue: WorkflowQueue,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.queue instanceof BullRuleConsistencyQueue) await this.queue.close();
    if (this.knowledgeQueue instanceof BullKnowledgeIngestionQueue)
      await this.knowledgeQueue.close();
    if (this.claudeMdQueue instanceof BullClaudeMdConsistencyQueue)
      await this.claudeMdQueue.close();
    if (this.workflowQueue instanceof BullWorkflowQueue) await this.workflowQueue.close();
    if (this.owned.db) await this.db.close();
    if (this.owned.redis) this.redis.disconnect();
  }
}

@Global()
@Module({})
export class InfraModule {
  static register(overrides: InfraOverrides = {}): DynamicModule {
    return {
      module: InfraModule,
      providers: [
        {
          provide: APP_CONFIG,
          useFactory: (): AppConfig => {
            const config = loadConfig();
            return overrides.config ? overrides.config(config) : config;
          },
        },
        {
          provide: RateLimiter,
          inject: [REDIS, APP_CONFIG],
          useFactory: (redis: Redis, config: AppConfig) =>
            new RateLimiter(redis, config.rateLimits.keyPrefix),
        },
        {
          provide: DB_CLIENT,
          inject: [APP_CONFIG],
          useFactory: (config: AppConfig): DbClient =>
            overrides.db ?? createDbClient(config.databaseUrl),
        },
        {
          // Conecta só no primeiro comando: a API sobe sem Redis e só o fluxo OAuth falha.
          provide: REDIS,
          inject: [APP_CONFIG],
          useFactory: (config: AppConfig): Redis =>
            overrides.redis ??
            new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 }),
        },
        {
          // Recusa IDENTITY_PROVIDER=fake fora de NODE_ENV=test: a API não sobe.
          provide: IDENTITY_PROVIDER,
          useFactory: (): IdentityProvider =>
            overrides.identityProvider ?? createIdentityProvider(process.env),
        },
        {
          // Recusa INTEGRATIONS_PROVIDER=fake fora de NODE_ENV=test: a API não sobe.
          provide: INTEGRATION_PROVIDERS,
          useFactory: (): IntegrationProviders =>
            overrides.integrations ?? createIntegrationProviders(process.env),
        },
        {
          provide: CREDENTIAL_VAULT,
          inject: [APP_CONFIG],
          useFactory: (config: AppConfig) =>
            new CredentialVault(new LazyMasterKeyProvider(config.masterKey)),
        },
        {
          // A fila só conecta no primeiro enfileiramento; com o Redis fora, a regra é salva e o job não entra.
          provide: RULE_CONSISTENCY_QUEUE,
          inject: [APP_CONFIG, REDIS],
          useFactory: (config: AppConfig, redis: Redis): RuleConsistencyQueue =>
            overrides.ruleConsistencyQueue ??
            BullRuleConsistencyQueue.forRedis(redis, config.queuePrefix),
        },
        {
          // Recusa STORAGE_PROVIDER=fake e EMBEDDINGS_PROVIDER=fake fora de NODE_ENV=test: a API não sobe.
          provide: KNOWLEDGE_SERVICES,
          useFactory: (): KnowledgeServices =>
            overrides.knowledge ?? createKnowledgeServices(process.env),
        },
        {
          // Como a fila das regras: com o Redis fora, o documento é salvo e a varredura do worker o encontra.
          provide: KNOWLEDGE_INGESTION_QUEUE,
          inject: [APP_CONFIG, REDIS],
          useFactory: (config: AppConfig, redis: Redis): KnowledgeIngestionQueue =>
            overrides.knowledgeIngestionQueue ??
            BullKnowledgeIngestionQueue.forRedis(redis, config.queuePrefix),
        },
        {
          // Como as outras filas: com o Redis fora, a checagem do CLAUDE.md fica para o próximo push.
          provide: CLAUDE_MD_CONSISTENCY_QUEUE,
          inject: [APP_CONFIG, REDIS],
          useFactory: (config: AppConfig, redis: Redis): ClaudeMdConsistencyQueue =>
            overrides.claudeMdConsistencyQueue ??
            BullClaudeMdConsistencyQueue.forRedis(
              redis,
              config.queuePrefix,
              config.claudeMdConsistencyDelayMs,
            ),
        },
        {
          // Sincronização, comentários e webhooks (feature 009). Só conecta no primeiro enfileiramento.
          provide: WORKFLOW_QUEUE,
          inject: [APP_CONFIG, REDIS],
          useFactory: (config: AppConfig, redis: Redis): WorkflowQueue =>
            overrides.workflowQueue ??
            BullWorkflowQueue.forRedis(redis, config.queuePrefix, {
              intakeWaitMs: config.issueIntakeWaitMs,
              contextWaitMs: config.issueContextWaitMs,
              conflictWaitMs: config.ruleConflictWaitMs,
            }),
        },
        {
          provide: InfraLifecycle,
          inject: [
            DB_CLIENT,
            REDIS,
            RULE_CONSISTENCY_QUEUE,
            KNOWLEDGE_INGESTION_QUEUE,
            CLAUDE_MD_CONSISTENCY_QUEUE,
            WORKFLOW_QUEUE,
          ],
          useFactory: (
            db: DbClient,
            redis: Redis,
            queue: RuleConsistencyQueue,
            knowledgeQueue: KnowledgeIngestionQueue,
            claudeMdQueue: ClaudeMdConsistencyQueue,
            workflowQueue: WorkflowQueue,
          ) =>
            new InfraLifecycle(
              db,
              redis,
              { db: !overrides.db, redis: !overrides.redis },
              queue,
              knowledgeQueue,
              claudeMdQueue,
              workflowQueue,
            ),
        },
      ],
      exports: [
        RateLimiter,
        APP_CONFIG,
        DB_CLIENT,
        REDIS,
        IDENTITY_PROVIDER,
        INTEGRATION_PROVIDERS,
        CREDENTIAL_VAULT,
        RULE_CONSISTENCY_QUEUE,
        KNOWLEDGE_SERVICES,
        KNOWLEDGE_INGESTION_QUEUE,
        CLAUDE_MD_CONSISTENCY_QUEUE,
        WORKFLOW_QUEUE,
      ],
    };
  }
}
