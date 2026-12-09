// Filas que a API alimenta para o worker (BullMQ): a checagem de consistência regra × regra (ADR-0007;
// feature 005) e a ingestão de documentos da base de conhecimento (feature 006). O enfileiramento acontece
// depois do commit e nunca derruba a ação do usuário: se o Redis falhar, o dado já está salvo e a varredura
// agendada do worker cobre o job que não entrou.
import { Logger } from "@nestjs/common";
import {
  CLAUDE_MD_CONSISTENCY_CHECK_JOB,
  CLAUDE_MD_CONSISTENCY_JOB_OPTIONS,
  claudeMdConsistencyJobId,
  KNOWLEDGE_INGEST_JOB,
  KNOWLEDGE_INGEST_JOB_OPTIONS,
  KNOWLEDGE_QUEUE,
  knowledgeIngestJobId,
  RULE_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_JOB_OPTIONS,
  ruleConsistencyJobId,
  RULES_QUEUE,
  type ClaudeMdRepositoryJobData,
  type KnowledgeIngestJobData,
  type RuleConsistencyJobData,
} from "@issue-pilot/domain";
import { Queue, type JobsOptions } from "bullmq";
import type { Redis } from "ioredis";
import { describeForLog } from "../common/errors/error.filter.js";

export interface RuleConsistencyQueue {
  /** Nunca rejeita: falha ao enfileirar só é logada. */
  enqueue(job: RuleConsistencyJobData): Promise<void>;
}

export interface KnowledgeIngestionQueue {
  /** Nunca rejeita: falha ao enfileirar só é logada (a varredura do worker reenfileira a versão parada). */
  enqueue(job: KnowledgeIngestJobData): Promise<void>;
}

export interface ClaudeMdConsistencyQueue {
  /**
   * O `CLAUDE.md` validado do repositório mudou: pede a comparação com as regras (feature 008). Nunca
   * rejeita: falha ao enfileirar só é logada (a checagem volta no próximo push ou em "Revalidar").
   */
  enqueue(job: ClaudeMdRepositoryJobData): Promise<void>;
}

/** O que a implementação usa da fila do BullMQ (os testes passam uma simulada). */
export interface JobQueue<T = RuleConsistencyJobData> {
  add(name: string, data: T, opts: JobsOptions): Promise<unknown>;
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

interface JobSpec<T> {
  jobName: string;
  options: JobsOptions;
  jobId(job: T): string;
  /** Texto do log quando o enfileiramento falha (ids, nunca conteúdo). */
  describe(job: T): string;
}

/**
 * Enfileira um tipo de job numa fila do BullMQ. A fila só é criada no primeiro enfileiramento: a API sobe
 * sem Redis. Depois de uma falha ela é descartada e recriada no próximo (a conexão do BullMQ não se recupera
 * de uma inicialização que falhou).
 */
class BullEnqueuer<T> {
  private queue: JobQueue<T> | null = null;

  constructor(
    private readonly logger: Logger,
    private readonly spec: JobSpec<T>,
    private readonly createQueue: () => JobQueue<T>,
    private readonly timeoutMs: number,
  ) {}

  async enqueue(job: T): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      this.queue ??= this.createQueue();
      const added = this.queue.add(this.spec.jobName, job, {
        ...this.spec.options,
        jobId: this.spec.jobId(job),
      });
      // Se o tempo esgotar e o `add` terminar depois, o id do job evita a repetição.
      added.catch(() => {});
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new EnqueueTimeoutError()), this.timeoutMs);
      });
      await Promise.race([added, timeout]);
    } catch (error) {
      this.discardQueue();
      // Nunca a mensagem: o erro de conexão pode trazer a URL do Redis.
      this.logger.error(`Falha ao enfileirar ${this.spec.describe(job)}: ${describeForLog(error)}`);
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

export class BullRuleConsistencyQueue implements RuleConsistencyQueue {
  private readonly enqueuer: BullEnqueuer<RuleConsistencyJobData>;

  constructor(
    createQueue: () => JobQueue<RuleConsistencyJobData>,
    timeoutMs: number = ENQUEUE_TIMEOUT_MS,
  ) {
    this.enqueuer = new BullEnqueuer<RuleConsistencyJobData>(
      new Logger("RuleConsistencyQueue"),
      {
        jobName: RULE_CONSISTENCY_CHECK_JOB,
        options: RULE_CONSISTENCY_JOB_OPTIONS,
        jobId: ruleConsistencyJobId,
        describe: (job) => `a checagem de consistência da regra ${job.ruleId} (v${job.version})`,
      },
      createQueue,
      timeoutMs,
    );
  }

  /** Fila `rules` no Redis da API, com o prefixo do ambiente (`QUEUE_PREFIX`), o mesmo do worker. */
  static forRedis(redis: Redis, prefix: string): BullRuleConsistencyQueue {
    return new BullRuleConsistencyQueue(
      () => new Queue<RuleConsistencyJobData>(RULES_QUEUE, { connection: redis, prefix }),
    );
  }

  enqueue(job: RuleConsistencyJobData): Promise<void> {
    return this.enqueuer.enqueue(job);
  }

  close(): Promise<void> {
    return this.enqueuer.close();
  }
}

export class BullKnowledgeIngestionQueue implements KnowledgeIngestionQueue {
  private readonly enqueuer: BullEnqueuer<KnowledgeIngestJobData>;

  constructor(
    createQueue: () => JobQueue<KnowledgeIngestJobData>,
    timeoutMs: number = ENQUEUE_TIMEOUT_MS,
  ) {
    this.enqueuer = new BullEnqueuer<KnowledgeIngestJobData>(
      new Logger("KnowledgeIngestionQueue"),
      {
        jobName: KNOWLEDGE_INGEST_JOB,
        options: KNOWLEDGE_INGEST_JOB_OPTIONS,
        jobId: knowledgeIngestJobId,
        describe: (job) => `a ingestão da versão ${job.versionId} do documento ${job.documentId}`,
      },
      createQueue,
      timeoutMs,
    );
  }

  /** Fila `knowledge` no Redis da API, com o prefixo do ambiente (`QUEUE_PREFIX`), o mesmo do worker. */
  static forRedis(redis: Redis, prefix: string): BullKnowledgeIngestionQueue {
    return new BullKnowledgeIngestionQueue(
      () => new Queue<KnowledgeIngestJobData>(KNOWLEDGE_QUEUE, { connection: redis, prefix }),
    );
  }

  enqueue(job: KnowledgeIngestJobData): Promise<void> {
    return this.enqueuer.enqueue(job);
  }

  close(): Promise<void> {
    return this.enqueuer.close();
  }
}

export class BullClaudeMdConsistencyQueue implements ClaudeMdConsistencyQueue {
  private readonly enqueuer: BullEnqueuer<ClaudeMdRepositoryJobData>;

  /**
   * `delayMs`: espera antes de o job rodar. O id é um por repositório, então pushes seguidos dentro da espera
   * viram um job só (o worker lê o conteúdo validado na hora de processar).
   */
  constructor(
    createQueue: () => JobQueue<ClaudeMdRepositoryJobData>,
    delayMs: number,
    timeoutMs: number = ENQUEUE_TIMEOUT_MS,
  ) {
    this.enqueuer = new BullEnqueuer<ClaudeMdRepositoryJobData>(
      new Logger("ClaudeMdConsistencyQueue"),
      {
        jobName: CLAUDE_MD_CONSISTENCY_CHECK_JOB,
        options: { ...CLAUDE_MD_CONSISTENCY_JOB_OPTIONS, delay: delayMs },
        jobId: claudeMdConsistencyJobId,
        describe: (job) => `a checagem do CLAUDE.md do repositório ${job.repositoryId}`,
      },
      createQueue,
      timeoutMs,
    );
  }

  /** Fila `rules` no Redis da API, com o prefixo do ambiente (`QUEUE_PREFIX`), o mesmo do worker. */
  static forRedis(redis: Redis, prefix: string, delayMs: number): BullClaudeMdConsistencyQueue {
    return new BullClaudeMdConsistencyQueue(
      () => new Queue<ClaudeMdRepositoryJobData>(RULES_QUEUE, { connection: redis, prefix }),
      delayMs,
    );
  }

  enqueue(job: ClaudeMdRepositoryJobData): Promise<void> {
    return this.enqueuer.enqueue(job);
  }

  close(): Promise<void> {
    return this.enqueuer.close();
  }
}
