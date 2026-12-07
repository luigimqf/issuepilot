// Filas que a API alimenta para o worker (BullMQ). Hoje só a checagem de consistência regra × regra
// (ADR-0007; feature 005). O enfileiramento acontece depois do commit e nunca derruba a ação do usuário:
// se o Redis falhar, a regra já está salva e o agendado diário do worker confere a versão pendente.
import { Logger } from "@nestjs/common";
import {
  RULE_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_JOB_OPTIONS,
  ruleConsistencyJobId,
  RULES_QUEUE,
  type RuleConsistencyJobData,
} from "@issue-pilot/domain";
import { Queue, type JobsOptions } from "bullmq";
import type { Redis } from "ioredis";
import { describeForLog } from "../common/errors/error.filter.js";

export interface RuleConsistencyQueue {
  /** Nunca rejeita: falha ao enfileirar só é logada. */
  enqueue(job: RuleConsistencyJobData): Promise<void>;
}

/** O que a implementação usa da fila do BullMQ (os testes passam uma simulada). */
export interface JobQueue {
  add(name: string, data: RuleConsistencyJobData, opts: JobsOptions): Promise<unknown>;
  close?(): Promise<void>;
}

/** Espera máxima pelo Redis ao enfileirar: a requisição do usuário nunca fica presa à fila. */
export const ENQUEUE_TIMEOUT_MS = 2_000;

class EnqueueTimeoutError extends Error {
  constructor() {
    super("Tempo esgotado ao enfileirar.");
    this.name = "EnqueueTimeoutError";
  }
}

export class BullRuleConsistencyQueue implements RuleConsistencyQueue {
  private readonly logger = new Logger("RuleConsistencyQueue");
  private queue: JobQueue | null = null;

  /**
   * A fila só é criada no primeiro enfileiramento: a API sobe sem Redis. Depois de uma falha ela é
   * descartada e recriada no próximo (a conexão do BullMQ não se recupera de uma inicialização que falhou).
   */
  constructor(
    private readonly createQueue: () => JobQueue,
    private readonly timeoutMs: number = ENQUEUE_TIMEOUT_MS,
  ) {}

  /** Fila `rules` no Redis da API, com o prefixo do ambiente (`QUEUE_PREFIX`), o mesmo do worker. */
  static forRedis(redis: Redis, prefix: string): BullRuleConsistencyQueue {
    return new BullRuleConsistencyQueue(
      () => new Queue<RuleConsistencyJobData>(RULES_QUEUE, { connection: redis, prefix }),
    );
  }

  async enqueue(job: RuleConsistencyJobData): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      this.queue ??= this.createQueue();
      const added = this.queue.add(RULE_CONSISTENCY_CHECK_JOB, job, {
        ...RULE_CONSISTENCY_JOB_OPTIONS,
        jobId: ruleConsistencyJobId(job),
      });
      // Se o tempo esgotar e o `add` terminar depois, o id por regra e versão evita o job repetido.
      added.catch(() => {});
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new EnqueueTimeoutError()), this.timeoutMs);
      });
      await Promise.race([added, timeout]);
    } catch (error) {
      this.discardQueue();
      // Nunca a mensagem: o erro de conexão pode trazer a URL do Redis.
      this.logger.error(
        `Falha ao enfileirar a checagem de consistência da regra ${job.ruleId} (v${job.version}): ${describeForLog(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** Solta a fila com problema sem esperar por ela; o próximo enfileiramento cria outra. */
  private discardQueue(): void {
    const broken = this.queue;
    this.queue = null;
    broken?.close?.().catch(() => {});
  }

  async close(): Promise<void> {
    await this.queue?.close?.();
    this.queue = null;
  }
}
