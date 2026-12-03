import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { log } from "./logger.js";
import { queues } from "./queues.js";

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("Variável REDIS_URL não definida (veja .env.example).");

// BullMQ exige maxRetriesPerRequest: null nas conexões dos workers.
const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
await connection.ping();

const workers = queues.map(
  ({ name, processor, concurrency }) =>
    new Worker(name, processor, { connection, concurrency: concurrency ?? 1 }),
);
log("info", "worker pronto", { queues: queues.map((q) => q.name) });

async function shutdown(signal: string): Promise<void> {
  log("info", "encerrando worker", { signal });
  await Promise.all(workers.map((worker) => worker.close()));
  await connection.quit();
  process.exit(0);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
