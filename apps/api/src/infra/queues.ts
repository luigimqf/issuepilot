// Filas que a API alimenta para o worker (BullMQ): a checagem de consistência regra × regra (ADR-0007;
// feature 005) e a ingestão de documentos da base de conhecimento (feature 006). O enfileiramento acontece
// depois do commit e nunca derruba a ação do usuário: se o Redis falhar, o dado já está salvo e a varredura
// agendada do worker cobre o job que não entrou.
import { Logger } from "@nestjs/common";
import {
  CLAUDE_MD_CONSISTENCY_CHECK_JOB,
  CLAUDE_MD_CONSISTENCY_JOB_OPTIONS,
  claudeMdConsistencyJobId,
  ISSUE_COMMENT_JOB,
  ISSUE_COMMENT_JOB_OPTIONS,
  ISSUE_SYNC_JOB,
  ISSUE_SYNC_JOB_OPTIONS,
  issueCommentJobId,
  issueSyncJobId,
  KNOWLEDGE_INGEST_JOB,
  KNOWLEDGE_INGEST_JOB_OPTIONS,
  KNOWLEDGE_QUEUE,
  knowledgeIngestJobId,
  RULE_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_JOB_OPTIONS,
  ruleConsistencyJobId,
  RULES_QUEUE,
  WEBHOOK_EVENTS_JOB,
  WEBHOOK_EVENTS_JOB_OPTIONS,
  webhookEventsJobId,
  WORKFLOW_QUEUE,
  type ClaudeMdRepositoryJobData,
  type IssueCommentJobData,
  type IssueSyncJobData,
  type KnowledgeIngestJobData,
  type RuleConsistencyJobData,
  type WebhookEventsJobData,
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

/** Fila `workflow` (feature 009): sincronização com o issue tracker, comentários e eventos de webhook. */
export interface WorkflowQueue {
  /**
   * A tarefa mudou de estado (ou o mapeamento foi salvo): pede a sincronização com o issue tracker. Nunca
   * rejeita: falha ao enfileirar só é logada, e a varredura `issues.sync.sweep` do worker reenfileira.
   */
  enqueueSync(job: IssueSyncJobData): Promise<void>;
  /** Rejeita se a fila não aceitar: o texto do comentário só existe no job (a rota responde 503). */
  enqueueComment(job: IssueCommentJobData): Promise<void>;
  /** Rejeita se a fila não aceitar: a rota do webhook responde 503 e o fornecedor reentrega. */
  enqueueWebhookEvents(job: WebhookEventsJobData): Promise<void>;
  /**
   * Retira o job do comentário antes de ele rodar (o pedido não pôde ser registrado depois de o job entrar na
   * fila). Nunca rejeita: devolve `false` e loga, sem o texto, se não conseguiu retirar.
   */
  cancelComment(job: IssueCommentJobData): Promise<boolean>;
}

/** O que a implementação usa da fila do BullMQ (os testes passam uma simulada). */
export interface JobQueue<T = RuleConsistencyJobData> {
  add(name: string, data: T, opts: JobsOptions): Promise<unknown>;
  /** Estado do job pelo id (`delayed` = esperando nova tentativa; `unknown` = não existe). */
  getJobState?(jobId: string): Promise<string>;
  /** Retira o job que não está rodando; devolve 0 se ele está rodando (travado por um worker). */
  remove?(jobId: string): Promise<number>;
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

/** Falha ao enfileirar um job que não pode ser perdido; sem a causa (pode trazer a URL do Redis). */
export class EnqueueFailedError extends Error {
  constructor() {
    super("Não foi possível enfileirar o job.");
    this.name = "EnqueueFailedError";
  }
}

interface JobSpec<T> {
  jobName: string;
  options: JobsOptions;
  jobId(job: T): string;
  /** Texto do log quando o enfileiramento falha (ids, nunca conteúdo). */
  describe(job: T): string;
  /** Depois de logar, relança a falha (quem chama responde 503). Padrão: a falha só é logada. */
  rethrow?: boolean;
  /**
   * O job com o mesmo id que espera nova tentativa (`delayed`) é retirado e enfileirado de novo: roda na hora
   * e com todas as tentativas (a transição nova não herda a espera nem o contador da anterior).
   */
  restartDelayed?: boolean;
  /**
   * Se o tempo esgotar e o job chegar ao Redis depois, ele é retirado antes de rodar: a recusa (503) quer
   * dizer que o job não roda. Exige uma espera inicial (`delay`) maior que o tempo da retirada.
   */
  cancelLate?: boolean;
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
    const jobId = this.spec.jobId(job);
    let added: Promise<void> | null = null;
    try {
      this.queue ??= this.createQueue();
      added = this.add(this.queue, jobId, job);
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
      if (added && error instanceof EnqueueTimeoutError && this.spec.cancelLate) {
        const late = added;
        late.then(
          () => this.cancel(job, "que chegou à fila depois do tempo limite"),
          () => {},
        );
      }
      if (this.spec.rethrow) throw new EnqueueFailedError();
    } finally {
      clearTimeout(timer);
    }
  }

  private async add(queue: JobQueue<T>, jobId: string, job: T): Promise<void> {
    if (this.spec.restartDelayed && queue.getJobState && queue.remove) {
      // Retirado só se ainda espera: se um worker o pegou nesse meio-tempo, `remove` devolve 0, o `add`
      // abaixo não faz nada e o job em execução aplica o estado novo (ele relê a tarefa).
      if ((await queue.getJobState(jobId)) === "delayed") await queue.remove(jobId);
    }
    await queue.add(this.spec.jobName, job, { ...this.spec.options, jobId });
  }

  /**
   * Retira o job antes de ele rodar: o que chegou ao Redis depois da recusa (ver `cancelLate`) ou o que não deve
   * mais rodar. `why` diz por que ele é retirado. Devolve se retirou; o que não pôde ser retirado fica no log,
   * só com os ids.
   */
  async cancel(job: T, why: string): Promise<boolean> {
    let removed: number;
    try {
      this.queue ??= this.createQueue();
      removed = (await this.queue.remove?.(this.spec.jobId(job))) ?? 0;
    } catch (error) {
      this.logger.warn(
        `Falha ao retirar ${this.spec.describe(job)}, ${why}: ${describeForLog(error)}`,
      );
      return false;
    }
    if (removed === 0) {
      this.logger.warn(
        `${this.spec.describe(job)}, ${why}, não pôde ser retirado (já está rodando ou terminou)`,
      );
      return false;
    }
    return true;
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

export class BullWorkflowQueue implements WorkflowQueue {
  private readonly sync: BullEnqueuer<IssueSyncJobData>;
  private readonly comments: BullEnqueuer<IssueCommentJobData>;
  private readonly webhooks: BullEnqueuer<WebhookEventsJobData>;

  constructor(createQueue: () => JobQueue<unknown>, timeoutMs: number = ENQUEUE_TIMEOUT_MS) {
    const logger = new Logger("WorkflowQueue");
    this.sync = new BullEnqueuer<IssueSyncJobData>(
      logger,
      {
        jobName: ISSUE_SYNC_JOB,
        options: ISSUE_SYNC_JOB_OPTIONS,
        jobId: issueSyncJobId,
        describe: (job) => `a sincronização da tarefa ${job.issueId}`,
        // Toda sincronização pedida pela API vem de uma transição ou do mapeamento salvo (tarefas `failed`,
        // sem job): recomeça o job que espera nova tentativa. A varredura do worker não recomeça.
        restartDelayed: true,
      },
      createQueue,
      timeoutMs,
    );
    this.comments = new BullEnqueuer<IssueCommentJobData>(
      logger,
      {
        jobName: ISSUE_COMMENT_JOB,
        options: ISSUE_COMMENT_JOB_OPTIONS,
        jobId: issueCommentJobId,
        // Nunca o texto do comentário.
        describe: (job) => `o comentário ${job.commentId} da tarefa ${job.issueId}`,
        rethrow: true,
        // A recusa (503) quer dizer "não será publicado": o job que chegar depois é retirado.
        cancelLate: true,
      },
      createQueue,
      timeoutMs,
    );
    this.webhooks = new BullEnqueuer<WebhookEventsJobData>(
      logger,
      {
        jobName: WEBHOOK_EVENTS_JOB,
        options: WEBHOOK_EVENTS_JOB_OPTIONS,
        jobId: webhookEventsJobId,
        describe: (job) => `a entrega de webhook ${job.deliveryRowId} (${job.provider})`,
        // O job que chegar depois do 503 roda e fecha a entrega normalmente (não é retirado).
        rethrow: true,
      },
      createQueue,
      timeoutMs,
    );
  }

  /** Fila `workflow` no Redis da API, com o prefixo do ambiente (`QUEUE_PREFIX`), o mesmo do worker. */
  static forRedis(redis: Redis, prefix: string): BullWorkflowQueue {
    return new BullWorkflowQueue(() => new Queue(WORKFLOW_QUEUE, { connection: redis, prefix }));
  }

  enqueueSync(job: IssueSyncJobData): Promise<void> {
    return this.sync.enqueue(job);
  }

  enqueueComment(job: IssueCommentJobData): Promise<void> {
    return this.comments.enqueue(job);
  }

  enqueueWebhookEvents(job: WebhookEventsJobData): Promise<void> {
    return this.webhooks.enqueue(job);
  }

  cancelComment(job: IssueCommentJobData): Promise<boolean> {
    return this.comments.cancel(job, "cujo pedido não pôde ser registrado");
  }

  async close(): Promise<void> {
    await Promise.all([this.sync.close(), this.comments.close(), this.webhooks.close()]);
  }
}
