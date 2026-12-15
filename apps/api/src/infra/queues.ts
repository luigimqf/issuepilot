// Filas que a API alimenta para o worker (BullMQ): a checagem de consistência regra × regra (ADR-0007;
// feature 005) e a ingestão de documentos da base de conhecimento (feature 006). O enfileiramento acontece
// depois do commit e nunca derruba a ação do usuário: se o Redis falhar, o dado já está salvo e a varredura
// agendada do worker cobre o job que não entrou.
import { Logger } from "@nestjs/common";
import {
  ASSIGNED_INTAKE_JOB,
  ASSIGNED_INTAKE_JOB_OPTIONS,
  assignedIntakeDeduplicationId,
  CLAUDE_MD_CONSISTENCY_CHECK_JOB,
  CLAUDE_MD_CONSISTENCY_JOB_OPTIONS,
  claudeMdConsistencyJobId,
  CONFLICTS_QUEUE,
  ISSUE_COMMENT_JOB,
  ISSUE_CONTEXT_JOB,
  ISSUE_COMMENT_JOB_OPTIONS,
  ISSUE_INTAKE_JOB,
  ISSUE_INTAKE_JOB_OPTIONS,
  ISSUE_SYNC_JOB,
  ISSUE_SYNC_JOB_OPTIONS,
  issueCommentJobId,
  issueSyncJobId,
  KNOWLEDGE_INGEST_JOB,
  KNOWLEDGE_INGEST_JOB_OPTIONS,
  KNOWLEDGE_QUEUE,
  knowledgeIngestJobId,
  RULE_CONFLICT_JOB,
  RULE_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_JOB_OPTIONS,
  ruleConsistencyJobId,
  RULE_SEVERITIES,
  RULES_QUEUE,
  SPEC_WAIT_JOB_OPTIONS,
  WEBHOOK_EVENTS_JOB,
  WEBHOOK_EVENTS_JOB_OPTIONS,
  webhookEventsJobId,
  WORKFLOW_QUEUE,
  type AssignedIntakeJobData,
  type AssignedIntakeJobResult,
  type ClaudeMdRepositoryJobData,
  type DocumentConflictFinding,
  type IssueCommentJobData,
  type IssueContextJobData,
  type IssueContextJobResult,
  type IssueIntakeJobData,
  type IssueIntakeJobResult,
  type IssueSyncJobData,
  type KnowledgeIngestJobData,
  type RuleConflictJobData,
  type RuleConflictJobResult,
  type RuleConsistencyJobData,
  type ScopeChangeJobFinding,
  type WebhookEventsJobData,
} from "@issue-pilot/domain";
import { Queue, QueueEvents, type JobsOptions, type QueueOptions } from "bullmq";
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
  /**
   * Entrada na pipeline (feature 010, ADR-0013): pede ao worker que releia uma tarefa no issue tracker e
   * valide a Definition of Ready, e espera o resultado por um prazo curto. Nunca rejeita: fila fora, job que
   * falhou ou prazo estourado viram `timeout`.
   */
  runIssueIntake(job: IssueIntakeJobData): Promise<IntakeRun<IssueIntakeJobResult>>;
  /** O mesmo para as tarefas atribuídas a um usuário (`GET /issues?assignee=me`). */
  runAssignedIntake(job: AssignedIntakeJobData): Promise<IntakeRun<AssignedIntakeJobResult>>;
  /**
   * Contexto da spec (feature 011, ADR-0014): pede ao worker a descrição e os comentários da tarefa no issue
   * tracker (já sem segredos) e espera por `ISSUE_CONTEXT_WAIT_MS`. Nunca rejeita: qualquer falha é `timeout`.
   */
  runIssueContext(job: IssueContextJobData): Promise<IntakeRun<IssueContextJobResult>>;
  /**
   * Validação de conflito com as regras (feature 011, ADR-0014): o worker julga com a Claude API, na fila
   * `conflicts`, e a API espera por `RULE_CONFLICT_WAIT_MS`. Nunca rejeita: qualquer falha é `timeout`.
   */
  runRuleConflictCheck(job: RuleConflictJobData): Promise<IntakeRun<RuleConflictJobResult>>;
}

/** Resultado do job, ou `timeout` quando ele não chegou a tempo. */
export type IntakeRun<T> = T | { status: "timeout" };

/** Prazo padrão da espera pela entrada na pipeline (`ISSUE_INTAKE_WAIT_MS`). */
export const ISSUE_INTAKE_DEFAULT_WAIT_MS = 8_000;

/** Prazo padrão da espera pelo contexto da spec (`ISSUE_CONTEXT_WAIT_MS`). */
export const ISSUE_CONTEXT_DEFAULT_WAIT_MS = 8_000;
/** Prazo padrão da espera pela validação de conflito (`RULE_CONFLICT_WAIT_MS`). */
export const RULE_CONFLICT_DEFAULT_WAIT_MS = 25_000;
/** Enfileira um job e espera o valor que o worker devolveu (os testes passam um simulado). */
export interface JobRunner {
  /**
   * Rejeita se o job falhar, se a fila não aceitar ou se passar de `waitMs`. `queue` é a fila do job (padrão:
   * `workflow`). Com `disposable`, o job sai do Redis quando a espera acaba: com o resultado lido, ou sem ele,
   * se ainda não começou (os jobs da spec, que carregam conteúdo do tenant e não servem a mais ninguém; a
   * entrada na pipeline fica, porque o pedido seguinte do dev espera o mesmo job). O job que já roda quando a
   * espera estoura é apagado pelo worker ao terminar (`apps/worker/src/specs/abandoned-jobs.ts`).
   */
  run(
    name: string,
    data: unknown,
    opts: JobsOptions,
    waitMs: number,
    queue?: string,
    disposable?: boolean,
  ): Promise<unknown>;
  close?(): Promise<void>;
}

/**
 * `JobRunner` do BullMQ: a fila e o `QueueEvents` só nascem no primeiro pedido. O `QueueEvents` fica
 * bloqueado lendo o Redis, e o BullMQ recusa para isso uma conexão com `maxRetriesPerRequest` (a da API tem,
 * para a requisição do usuário não ficar presa): ele ganha uma conexão própria, com as mesmas opções da API
 * e sem esse limite.
 */
class BullJobRunner implements JobRunner {
  /** Uma fila e um `QueueEvents` (com conexão própria) por nome de fila: `workflow` e `conflicts`. */
  private channels = new Map<string, { queue: Queue; events: QueueEvents; eventsRedis: Redis }>();

  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
  ) {}

  async run(
    name: string,
    data: unknown,
    opts: JobsOptions,
    waitMs: number,
    queueName: string = WORKFLOW_QUEUE,
    disposable = false,
  ): Promise<unknown> {
    try {
      let channel = this.channels.get(queueName);
      if (!channel) {
        const eventsRedis = this.redis.duplicate({ maxRetriesPerRequest: null });
        channel = {
          queue: new Queue(queueName, {
            connection: this.redis,
            prefix: this.prefix,
            ...queueStreamOptions(queueName),
          }),
          events: new QueueEvents(queueName, { connection: eventsRedis, prefix: this.prefix }),
          eventsRedis,
        };
        this.channels.set(queueName, channel);
      }
      // Sem isto, o job poderia terminar antes de o `QueueEvents` começar a ouvir.
      await channel.events.waitUntilReady();
      const job = await channel.queue.add(name, data, opts);
      let value: unknown;
      try {
        value = await job.waitUntilFinished(channel.events, waitMs);
      } catch (error) {
        // Ninguém espera mais o resultado: o job que ainda não começou sai da fila, com os dados (conteúdo do
        // tenant, como o texto da spec). Job já rodando está travado pelo worker e não sai: ele carrega o prazo
        // (`expiresAt`), e o worker o apaga ao terminar. O que falhou sai aqui.
        if (disposable) await job.remove().catch(() => undefined);
        throw error;
      }
      // Resultado lido: os dados e o resultado (a descrição da tarefa, as explicações do modelo) saem do Redis
      // agora, sem esperar a limpeza por idade do BullMQ, que só roda quando outro job da fila termina.
      if (disposable) await job.remove().catch(() => undefined);
      return value;
    } catch (error) {
      // A conexão do BullMQ não se recupera de uma inicialização que falhou: sem Redis, recria no próximo
      // pedido. (Prazo estourado com o Redis no ar não é motivo para recriar.)
      if (this.redis.status !== "ready") await this.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    const channels = [...this.channels.values()];
    this.channels = new Map();
    await Promise.allSettled(
      channels.flatMap((channel) => [channel.queue.close(), channel.events.close()]),
    );
    for (const channel of channels) channel.eventsRedis.disconnect();
  }
}

/**
 * Tamanho do histórico de eventos da fila `conflicts` (aproximado: o Redis apara em blocos). O evento de fim
 * de job leva o resultado (as explicações do modelo), e o padrão do BullMQ guarda 10 000 eventos. Só a API
 * cria a `Queue` desta fila (o worker usa `Worker`, que não grava a configuração): o valor vale para todos.
 * A fila `workflow` fica com o padrão: outras `Queue` dela, na API e no worker, gravariam o valor delas.
 */
export const CONFLICTS_EVENTS_MAX_LEN = 100;

function queueStreamOptions(queueName: string): Pick<QueueOptions, "streams"> {
  return queueName === CONFLICTS_QUEUE
    ? { streams: { events: { maxLen: CONFLICTS_EVENTS_MAX_LEN } } }
    : {};
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** O resultado do `issue.context` vem do Redis: confere o formato antes de servir. */
function parseIssueContextResult(value: unknown): IssueContextJobResult | null {
  if (!isRecord(value)) return null;
  if (value.status === "not_found" || value.status === "tracker_unavailable") {
    return { status: value.status };
  }
  if (value.status !== "ok" || typeof value.description !== "string") return null;
  if (!Array.isArray(value.comments)) return null;
  const comments = [];
  for (const comment of value.comments) {
    if (
      !isRecord(comment) ||
      typeof comment.author !== "string" ||
      typeof comment.body !== "string" ||
      typeof comment.createdAt !== "string" ||
      Number.isNaN(Date.parse(comment.createdAt))
    ) {
      return null;
    }
    comments.push({ author: comment.author, body: comment.body, createdAt: comment.createdAt });
  }
  return { status: "ok", description: value.description, comments };
}

/** O resultado do `rule_conflict.check` vem do Redis: confere o formato antes de decidir por ele. */
function parseRuleConflictResult(value: unknown): RuleConflictJobResult | null {
  if (!isRecord(value)) return null;
  if (value.status === "unavailable") return { status: "unavailable" };
  if (value.status !== "ok" || !Array.isArray(value.conflicts)) return null;
  const conflicts = [];
  for (const conflict of value.conflicts) {
    if (
      !isRecord(conflict) ||
      typeof conflict.ruleVersionId !== "string" ||
      typeof conflict.ruleTitle !== "string" ||
      typeof conflict.ruleVersion !== "number" ||
      typeof conflict.explanation !== "string" ||
      !(RULE_SEVERITIES as readonly unknown[]).includes(conflict.severity)
    ) {
      return null;
    }
    conflicts.push({
      ruleVersionId: conflict.ruleVersionId,
      ruleTitle: conflict.ruleTitle,
      ruleVersion: conflict.ruleVersion,
      severity: conflict.severity as (typeof RULE_SEVERITIES)[number],
      explanation: conflict.explanation,
    });
  }
  // Só com `subject: feedback` (feature 012): trechos da base contrariados e mudança de escopo.
  let documentConflicts: DocumentConflictFinding[] | undefined;
  if (value.documentConflicts !== undefined) {
    if (!Array.isArray(value.documentConflicts)) return null;
    documentConflicts = [];
    for (const conflict of value.documentConflicts) {
      if (
        !isRecord(conflict) ||
        typeof conflict.documentId !== "string" ||
        typeof conflict.documentVersionId !== "string" ||
        typeof conflict.title !== "string" ||
        typeof conflict.version !== "number" ||
        typeof conflict.explanation !== "string"
      ) {
        return null;
      }
      documentConflicts.push({
        documentId: conflict.documentId,
        documentVersionId: conflict.documentVersionId,
        title: conflict.title,
        version: conflict.version,
        explanation: conflict.explanation,
      });
    }
  }
  let scopeChange: ScopeChangeJobFinding | undefined;
  if (value.scopeChange !== undefined) {
    const scope = value.scopeChange;
    if (
      !isRecord(scope) ||
      typeof scope.detected !== "boolean" ||
      !Array.isArray(scope.affectedAcceptanceCriteria) ||
      !scope.affectedAcceptanceCriteria.every((code) => typeof code === "string") ||
      !(scope.explanation === null || typeof scope.explanation === "string")
    ) {
      return null;
    }
    scopeChange = {
      detected: scope.detected,
      affectedAcceptanceCriteria: scope.affectedAcceptanceCriteria as string[],
      explanation: scope.explanation,
    };
  }
  return {
    status: "ok",
    conflicts,
    ...(documentConflicts ? { documentConflicts } : {}),
    ...(scopeChange ? { scopeChange } : {}),
  };
}

const ISSUE_INTAKE_STATUSES = ["ok", "not_found", "tracker_unavailable"] as const;
const ASSIGNED_INTAKE_STATUSES = ["ok", "account_not_linked", "tracker_unavailable"] as const;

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

export interface WorkflowQueueOptions {
  /** Espera máxima ao enfileirar (sincronização, comentário, webhook). */
  timeoutMs?: number;
  /** Espera máxima pelo resultado da entrada na pipeline (`ISSUE_INTAKE_WAIT_MS`). */
  intakeWaitMs?: number;
  /** Espera máxima pelo contexto da spec (`ISSUE_CONTEXT_WAIT_MS`). */
  contextWaitMs?: number;
  /** Espera máxima pela validação de conflito (`RULE_CONFLICT_WAIT_MS`). */
  conflictWaitMs?: number;
  /** Quem enfileira e espera a entrada; sem ele, toda entrada devolve `timeout`. */
  runner?: () => JobRunner;
}

export class BullWorkflowQueue implements WorkflowQueue {
  private readonly sync: BullEnqueuer<IssueSyncJobData>;
  private readonly comments: BullEnqueuer<IssueCommentJobData>;
  private readonly webhooks: BullEnqueuer<WebhookEventsJobData>;
  private readonly logger = new Logger("WorkflowQueue");
  private readonly intakeWaitMs: number;
  private readonly contextWaitMs: number;
  private readonly conflictWaitMs: number;
  private readonly createRunner: (() => JobRunner) | null;
  private runner: JobRunner | null = null;

  constructor(
    createQueue: () => JobQueue<unknown>,
    /** Um número é a espera máxima ao enfileirar (`timeoutMs`). */
    optionsOrTimeout: WorkflowQueueOptions | number = {},
  ) {
    const options =
      typeof optionsOrTimeout === "number" ? { timeoutMs: optionsOrTimeout } : optionsOrTimeout;
    const logger = this.logger;
    const timeoutMs = options.timeoutMs ?? ENQUEUE_TIMEOUT_MS;
    this.intakeWaitMs = options.intakeWaitMs ?? ISSUE_INTAKE_DEFAULT_WAIT_MS;
    this.contextWaitMs = options.contextWaitMs ?? ISSUE_CONTEXT_DEFAULT_WAIT_MS;
    this.conflictWaitMs = options.conflictWaitMs ?? RULE_CONFLICT_DEFAULT_WAIT_MS;
    this.createRunner = options.runner ?? null;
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
  static forRedis(
    redis: Redis,
    prefix: string,
    /** Um número é só a espera da entrada na pipeline. */
    waits:
      number | Pick<WorkflowQueueOptions, "intakeWaitMs" | "contextWaitMs" | "conflictWaitMs"> = {},
  ): BullWorkflowQueue {
    return new BullWorkflowQueue(() => new Queue(WORKFLOW_QUEUE, { connection: redis, prefix }), {
      ...(typeof waits === "number" ? { intakeWaitMs: waits } : waits),
      runner: () => new BullJobRunner(redis, prefix),
    });
  }

  async runIssueContext(job: IssueContextJobData): Promise<IntakeRun<IssueContextJobResult>> {
    const result = await this.runAndWait(
      ISSUE_CONTEXT_JOB,
      // O prazo deixa o worker pular a leitura do Jira e apagar o job que termina depois que a API desistiu.
      { ...job, expiresAt: Date.now() + this.contextWaitMs },
      SPEC_WAIT_JOB_OPTIONS,
      this.contextWaitMs,
      WORKFLOW_QUEUE,
      `o contexto da tarefa ${job.issueId}`,
    );
    return parseIssueContextResult(result.value) ?? this.oddResult(result, "o contexto da tarefa");
  }

  async runRuleConflictCheck(job: RuleConflictJobData): Promise<IntakeRun<RuleConflictJobResult>> {
    const result = await this.runAndWait(
      RULE_CONFLICT_JOB,
      // Depois do prazo a API já respondeu 503: o worker descarta o job sem chamar a Claude API.
      { ...job, expiresAt: Date.now() + this.conflictWaitMs },
      SPEC_WAIT_JOB_OPTIONS,
      this.conflictWaitMs,
      CONFLICTS_QUEUE,
      // Nunca o texto julgado.
      `a validação de conflito da tarefa ${job.issueId}`,
    );
    return (
      parseRuleConflictResult(result.value) ?? this.oddResult(result, "a validação de conflito")
    );
  }

  private oddResult(result: { answered: boolean }, what: string): { status: "timeout" } {
    if (result.answered) this.logger.error(`Resposta fora do formato para ${what}.`);
    return { status: "timeout" };
  }

  /**
   * Enfileira na fila pedida e espera o worker. Qualquer falha (fila fora, job que falhou, prazo) devolve
   * `answered: false`; o log leva só o tipo do erro.
   */
  private async runAndWait(
    name: string,
    data: unknown,
    options: JobsOptions,
    waitMs: number,
    queueName: string,
    what: string,
  ): Promise<{ answered: boolean; value: unknown }> {
    if (!this.createRunner) return { answered: false, value: null };
    let timer: NodeJS.Timeout | undefined;
    try {
      this.runner ??= this.createRunner();
      // O prazo cobre o enfileiramento e a espera: a requisição do usuário nunca fica presa à fila.
      const value = await Promise.race([
        this.runner.run(name, data, { ...options }, waitMs, queueName, true),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new EnqueueTimeoutError()), waitMs);
        }),
      ]);
      return { answered: true, value };
    } catch (error) {
      // Só o tipo do erro: a mensagem do cliente Redis pode trazer a URL com a senha.
      this.logger.error(`Não foi possível concluir ${what}: ${describeForLog(error)}`);
      return { answered: false, value: null };
    } finally {
      clearTimeout(timer);
    }
  }

  runIssueIntake(job: IssueIntakeJobData): Promise<IntakeRun<IssueIntakeJobResult>> {
    return this.runIntake(
      ISSUE_INTAKE_JOB,
      job,
      ISSUE_INTAKE_JOB_OPTIONS,
      ISSUE_INTAKE_STATUSES,
      `a entrada da tarefa ${job.issueKey}`,
    );
  }

  runAssignedIntake(job: AssignedIntakeJobData): Promise<IntakeRun<AssignedIntakeJobResult>> {
    return this.runIntake(
      ASSIGNED_INTAKE_JOB,
      job,
      // Um job por usuário enquanto ele espera ou roda: o pedido seguinte espera o mesmo job.
      { ...ASSIGNED_INTAKE_JOB_OPTIONS, deduplication: { id: assignedIntakeDeduplicationId(job) } },
      ASSIGNED_INTAKE_STATUSES,
      `a importação das tarefas do usuário ${job.userId}`,
    );
  }

  /** Enfileira, espera o worker e confere o formato da resposta. Qualquer falha vira `timeout`. */
  private async runIntake<S extends string>(
    name: string,
    data: unknown,
    options: JobsOptions,
    statuses: readonly S[],
    what: string,
  ): Promise<{ status: S } | { status: "timeout" }> {
    if (!this.createRunner) return { status: "timeout" };
    let timer: NodeJS.Timeout | undefined;
    try {
      this.runner ??= this.createRunner();
      // O prazo cobre o enfileiramento e a espera: a requisição do usuário nunca fica presa à fila.
      const result = await Promise.race([
        this.runner.run(name, data, { ...options }, this.intakeWaitMs),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new EnqueueTimeoutError()), this.intakeWaitMs);
        }),
      ]);
      const status = (result as { status?: unknown } | null)?.status;
      if (typeof status === "string" && (statuses as readonly string[]).includes(status)) {
        return { status: status as S };
      }
      this.logger.error(`Resposta fora do formato para ${what}.`);
    } catch (error) {
      // Só o tipo do erro: a mensagem do cliente Redis pode trazer a URL com a senha.
      this.logger.error(`Não foi possível concluir ${what}: ${describeForLog(error)}`);
    } finally {
      clearTimeout(timer);
    }
    return { status: "timeout" };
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
    await Promise.all([
      this.sync.close(),
      this.comments.close(),
      this.webhooks.close(),
      this.runner?.close?.(),
    ]);
  }
}
