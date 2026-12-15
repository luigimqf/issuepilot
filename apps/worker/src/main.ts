import { Queue, Worker, type Job } from "bullmq";
import { createAiClients } from "@issue-pilot/ai";
import { createDbClient } from "@issue-pilot/db";
import {
  CLAUDE_MD_CONSISTENCY_CHECK_JOB,
  CLAUDE_MD_CONSISTENCY_JOB_OPTIONS,
  claudeMdConsistencyJobId,
  KNOWLEDGE_INGEST_JOB,
  KNOWLEDGE_INGEST_JOB_OPTIONS,
  KNOWLEDGE_QUEUE,
  KNOWLEDGE_RULES_SUGGEST_JOB,
  KNOWLEDGE_RULES_SUGGEST_JOB_OPTIONS,
  knowledgeIngestJobId,
  knowledgeRulesSuggestJobId,
  RULE_CONFLICT_CACHE_DEFAULT_TTL_SECONDS,
  RULE_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_JOB_OPTIONS,
  ruleConsistencyJobId,
  RULES_QUEUE,
  SPEC_GENERATING_TIMEOUT_MS,
  SYNC_DEFAULT_BACKOFF_BASE_MS,
  WORKFLOW_QUEUE,
} from "@issue-pilot/domain";
import {
  createIntegrationProviders,
  CredentialVault,
  LazyMasterKeyProvider,
  masterKeyConfigFromEnv,
} from "@issue-pilot/integrations";
import { createKnowledgeServices } from "@issue-pilot/knowledge";
import { Redis } from "ioredis";
import { log } from "./logger.js";
import { cancelIssueComment, enqueueIssueComment, enqueueIssueSync } from "./workflow/enqueue.js";
import { createQueues } from "./queues.js";
import { schedulersEnabled, syncSchedulers } from "./schedulers.js";
import { removeAbandonedSpecJob } from "./specs/abandoned-jobs.js";

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("Variável REDIS_URL não definida (veja .env.example).");
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Variável DATABASE_URL não definida (veja .env.example).");

// Mesma base da API (apps/api/src/config.ts): a URL do webhook do Jira precisa ser idêntica. Sem ela, a
// reconciliação apagaria o webhook e registraria uma URL relativa.
const webhookBaseUrl = (process.env.WEBHOOK_BASE_URL || process.env.API_URL || "").replace(
  /\/+$/,
  "",
);
if (!webhookBaseUrl)
  throw new Error("Variável API_URL (ou WEBHOOK_BASE_URL) não definida (veja .env.example).");

// Prefixo das filas, o mesmo da API (`QUEUE_PREFIX`): separa ambientes que dividem o Redis (o e2e usa um
// prefixo próprio para o worker do docker compose não consumir os jobs do teste).
const prefix = process.env.QUEUE_PREFIX || "bull";

// BullMQ exige maxRetriesPerRequest: null nas conexões dos workers.
const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
await connection.ping();
// Conexão própria do cache do veredito de conflito (ADR-0014): a do BullMQ (`maxRetriesPerRequest: null`)
// segura o comando enquanto o Redis está fora, e o julgamento ficaria parado no cache. Esta falha logo, e o
// julgamento segue sem o cache.
const verdictCacheRedis = connection.duplicate({ maxRetriesPerRequest: 1, commandTimeout: 1_000 });

// Fila `rules`: a varredura diária reenfileira as checagens de consistência que ficaram pendentes, e a
// checagem regra × regra encadeia a do `CLAUDE.md` (feature 008).
const rulesQueue = new Queue(RULES_QUEUE, { connection, prefix });

// Fila `knowledge`: o worker enfileira a sugestão de regras depois de indexar, e a varredura reenfileira o
// que ficou parado.
const knowledgeQueue = new Queue(KNOWLEDGE_QUEUE, { connection, prefix });

// Fila `workflow` (feature 009): o processamento de webhook, o timeout e a varredura enfileiram a
// sincronização das tarefas com o issue tracker.
const workflowQueue = new Queue(WORKFLOW_QUEUE, { connection, prefix });

/** Inteiro positivo de uma variável de ambiente, ou o padrão; valor inválido impede a subida. */
function positiveIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} inválido: use um inteiro positivo.`);
  }
  return value;
}

// Base da espera entre tentativas da sincronização (1 min; o e2e usa um valor baixo).
const issueSyncBackoffBaseMs = positiveIntEnv(
  "ISSUE_SYNC_BACKOFF_BASE_MS",
  SYNC_DEFAULT_BACKOFF_BASE_MS,
);
// Tempo em spec_generating até a tarefa voltar ao estado anterior (RF-014: 2 h).
const specGeneratingTimeoutMs =
  positiveIntEnv("SPEC_GENERATING_TIMEOUT_MINUTES", SPEC_GENERATING_TIMEOUT_MS / 60_000) * 60_000;

// Por quanto tempo o veredito da validação de conflito do mesmo texto é reaproveitado (ADR-0014).
const ruleConflictCacheTtlSeconds = positiveIntEnv(
  "RULE_CONFLICT_CACHE_TTL_SECONDS",
  RULE_CONFLICT_CACHE_DEFAULT_TTL_SECONDS,
);

// Recusa AI_PROVIDER=fake fora de NODE_ENV=test. A chave da Claude API só é exigida no primeiro uso.
const ai = createAiClients(process.env);
// Recusa STORAGE_PROVIDER=fake e EMBEDDINGS_PROVIDER=fake fora de NODE_ENV=test, como a API.
const knowledge = createKnowledgeServices(process.env);

// Recusa KMS_PROVIDER desconhecido na subida, como a API.
const masterKey = masterKeyConfigFromEnv(process.env);
const db = createDbClient(databaseUrl);
const queues = createQueues({
  db,
  // Recusa INTEGRATIONS_PROVIDER=fake fora de NODE_ENV=test, como a API.
  providers: createIntegrationProviders(process.env),
  vault: new CredentialVault(new LazyMasterKeyProvider(masterKey)),
  redis: connection,
  webhookBaseUrl,
  ruleConsistency: ai.ruleConsistency,
  enqueueRuleConsistency: async (job) => {
    await rulesQueue.add(RULE_CONSISTENCY_CHECK_JOB, job, {
      ...RULE_CONSISTENCY_JOB_OPTIONS,
      jobId: ruleConsistencyJobId(job),
    });
  },
  claudeMdConsistency: ai.claudeMdConsistency,
  // Sem espera: a regra já foi conferida; o id por regra e versão barra a repetição.
  enqueueClaudeMdConsistency: async (job) => {
    await rulesQueue.add(CLAUDE_MD_CONSISTENCY_CHECK_JOB, job, {
      ...CLAUDE_MD_CONSISTENCY_JOB_OPTIONS,
      jobId: claudeMdConsistencyJobId(job),
    });
  },
  storage: knowledge.storage,
  embedder: knowledge.embedder,
  ruleSuggester: ai.ruleSuggester,
  enqueueKnowledgeIngest: async (job) => {
    await knowledgeQueue.add(KNOWLEDGE_INGEST_JOB, job, {
      ...KNOWLEDGE_INGEST_JOB_OPTIONS,
      jobId: knowledgeIngestJobId(job),
    });
  },
  enqueueKnowledgeRulesSuggest: async (job) => {
    await knowledgeQueue.add(KNOWLEDGE_RULES_SUGGEST_JOB, job, {
      ...KNOWLEDGE_RULES_SUGGEST_JOB_OPTIONS,
      jobId: knowledgeRulesSuggestJobId(job),
    });
  },
  enqueueIssueSync: (job, options) => enqueueIssueSync(workflowQueue, job, options),
  enqueueIssueComment: (job) => enqueueIssueComment(workflowQueue, job),
  cancelIssueComment: (job) => cancelIssueComment(workflowQueue, job),
  issueSyncBackoffBaseMs,
  specGeneratingTimeoutMs,
  specConflict: ai.specConflict,
  feedbackConflict: ai.feedbackConflict,
  // O veredito fica no Redis do worker, com o prefixo das filas (o e2e não mistura com o compose).
  ruleConflictCache: {
    get: (key) => verdictCacheRedis.get(`${prefix}:${key}`),
    set: async (key, value, ttlSeconds) => {
      await verdictCacheRedis.set(`${prefix}:${key}`, value, "EX", ttlSeconds);
    },
  },
  ruleConflictCacheTtlSeconds,
});

// Recusa WORKER_SCHEDULERS=off fora de NODE_ENV=test. O e2e desliga os agendados (ver schedulers.ts).
const scheduled = schedulersEnabled(process.env);
for (const { name, schedulers = [] } of queues) {
  if (schedulers.length === 0) continue;
  const queue = new Queue(name, { connection, prefix });
  await syncSchedulers(queue, schedulers, scheduled);
  await queue.close();
}

const workers = queues.map(({ name, processor, concurrency, backoffStrategy, onCompleted }) => {
  const worker = new Worker(name, processor, {
    connection,
    prefix,
    concurrency: concurrency ?? 1,
    ...(backoffStrategy ? { settings: { backoffStrategy } } : {}),
  });
  // Job de espera da spec que terminou depois do prazo: ninguém lê o resultado, e ele carrega conteúdo do
  // tenant (ver specs/abandoned-jobs.ts).
  const dropAbandoned = (job: Job | undefined) => {
    removeAbandonedSpecJob(job).catch((error: unknown) =>
      log("warn", "não foi possível apagar o job vencido", {
        queue: name,
        error: error instanceof Error ? error.name : "erro",
      }),
    );
  };
  worker.on("completed", dropAbandoned);
  worker.on("failed", dropAbandoned);
  if (onCompleted) {
    worker.on("completed", (job) => {
      onCompleted(job).catch((error: unknown) =>
        // Só o tipo do erro: a mensagem do banco traz os parâmetros. A varredura cobre o que ficou pendente.
        log("error", "falha depois de concluir o job", {
          queue: name,
          job: job.name,
          error: error instanceof Error ? error.name : "erro",
        }),
      );
    });
  }
  return worker;
});
log("info", "worker pronto", { queues: queues.map((q) => q.name), prefix, scheduled });

async function shutdown(signal: string): Promise<void> {
  log("info", "encerrando worker", { signal });
  await Promise.all(workers.map((worker) => worker.close()));
  await rulesQueue.close();
  await knowledgeQueue.close();
  await workflowQueue.close();
  verdictCacheRedis.disconnect();
  await connection.quit();
  await db.close();
  process.exit(0);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
