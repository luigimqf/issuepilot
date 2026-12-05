import { Queue, Worker } from "bullmq";
import { createDbClient } from "@issue-pilot/db";
import {
  createIntegrationProviders,
  CredentialVault,
  LazyMasterKeyProvider,
  masterKeyConfigFromEnv,
} from "@issue-pilot/integrations";
import { Redis } from "ioredis";
import { log } from "./logger.js";
import { createQueues } from "./queues.js";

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

// BullMQ exige maxRetriesPerRequest: null nas conexões dos workers.
const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
await connection.ping();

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
});

for (const { name, schedulers = [] } of queues) {
  if (schedulers.length === 0) continue;
  const queue = new Queue(name, { connection });
  for (const scheduler of schedulers) {
    await queue.upsertJobScheduler(
      scheduler.id,
      { pattern: scheduler.pattern, tz: "UTC" },
      { name: scheduler.jobName },
    );
  }
  await queue.close();
}

const workers = queues.map(
  ({ name, processor, concurrency }) =>
    new Worker(name, processor, { connection, concurrency: concurrency ?? 1 }),
);
log("info", "worker pronto", { queues: queues.map((q) => q.name) });

async function shutdown(signal: string): Promise<void> {
  log("info", "encerrando worker", { signal });
  await Promise.all(workers.map((worker) => worker.close()));
  await connection.quit();
  await db.close();
  process.exit(0);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
