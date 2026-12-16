// Entrada na pipeline e Definition of Ready (feature 010; ADR-0013). O único lugar que lê uma tarefa do issue
// tracker para decidir se ela entra, em que estado, e o que revalidar. Três gatilhos chegam aqui: o webhook de
// tarefa criada ou editada (`webhook.process`), o `/issue-pilot:list` (job `issues.intake.assigned`) e a
// revalidação pedida pela API (job `issue.intake`).
// A tarefa é lida fora da transação; a decisão (`planIntake`, do domínio) e a gravação ficam numa transação
// só, com a linha da tarefa travada: duas entradas da mesma tarefa (duas edições seguidas, um webhook junto
// com um `list`) rodam uma depois da outra, e a segunda decide sobre o que a primeira gravou. O estado muda
// pela máquina de estados (`decideTransition` + `issuesRepo.applyTransition`). Depois do commit, a
// sincronização e o comentário vão para a fila. O conteúdo da tarefa é dado: nunca vai para evento
// nem para log.
import { createHash } from "node:crypto";
import {
  appendEvent,
  eventsRepo,
  identityRepo,
  integrationsRepo,
  isUniqueViolation,
  issuesRepo,
  issueTemplatesRepo,
  projectsRepo,
  scopeChangesRepo,
  type IntegrationRow,
  type IssueRow,
  type Tx,
} from "@issue-pilot/db";
import {
  decideTransition,
  evaluateReadiness,
  INTAKE_COMMENTS,
  intakeCommentText,
  mapTrackerIssueType,
  OPT_IN_LABEL,
  planIntake,
  resolveKeptAssignee,
  resolveEffectiveTemplates,
  WORKFLOW_SYSTEM_ACTORS,
  type AssignedIntakeJobData,
  type AssignedIntakeJobResult,
  type IntakeTrigger,
  type IssueCommentJobData,
  type IssueIntakeJobData,
  type IssueIntakeJobResult,
  type IssueSyncJobData,
  type IssueType,
  type Readiness,
} from "@issue-pilot/domain";
import {
  isIntegrationError,
  type IssueTrackerProvider,
  type TrackerIssue,
} from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import type { IssueSyncEnqueueOptions } from "./enqueue.js";
import { isRecord, isUuid, openIssueTracker, type TrackerDeps } from "./tracker.js";

/**
 * Hash do conteúdo da tarefa que a spec lê (título, descrição, tipo e prioridade, como vieram do tracker). É o
 * que diz se a tarefa foi editada: status, labels, responsável e comentários ficam fora.
 */
export function trackerContentSha256(
  issue: Pick<TrackerIssue, "summary" | "description" | "issueType" | "priority">,
): string {
  return createHash("sha256")
    .update(JSON.stringify([issue.summary, issue.description, issue.issueType, issue.priority]))
    .digest("hex");
}

export interface IssueIntakeDeps extends TrackerDeps {
  enqueueIssueSync: (job: IssueSyncJobData, options?: IssueSyncEnqueueOptions) => Promise<void>;
  /** Enfileira `issue.comment` (o texto só vive no job). */
  enqueueIssueComment: (job: IssueCommentJobData) => Promise<void>;
  /** Retira o job do comentário (o `issue.comment_requested` não foi gravado). */
  cancelIssueComment: (job: IssueCommentJobData) => Promise<void>;
  /** Falha ao enfileirar a sincronização ou o comentário, ou numa tarefa do lote; nunca recebe o conteúdo. */
  onError?: (what: "sync" | "comment" | "issue", error: unknown) => void;
  /** Só para testes: roda entre a leitura da tarefa no banco (com a linha já travada) e a gravação. */
  beforeApply?: (issueId: string) => Promise<void>;
}

export interface IntakeContext {
  trigger: IntakeTrigger;
  /** A entrada veio de uma edição no tracker (webhook), não de uma consulta. */
  edited: boolean;
  /** O webhook disse que a label de opt-in saiu nesta edição. */
  optInLabelRemoved?: boolean;
  /**
   * Entrega do webhook (`webhook_deliveries.id`): a entrega processada de novo depois de uma falha não grava
   * outra vez o `issue.opt_in_label_removed`.
   */
  deliveryId?: string;
}

export type IntakeOutcome = "imported" | "updated" | "ignored" | "skipped_unmapped";

export type IntakeResult =
  { status: "ok"; outcome: IntakeOutcome } | { status: "not_found" | "tracker_unavailable" };

const SYSTEM = { actorType: "system", actorId: WORKFLOW_SYSTEM_ACTORS.intake } as const;
/** Chave de tarefa como o contrato a aceita (`IssueKey`). */
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-[0-9]+$/;
/** Tarefas do dev revalidadas por fora da busca do tracker, por chamada do `list`. */
const REVALIDATE_LIMIT = 50;

/** O que fazer depois do commit. */
interface AfterCommit {
  outcome: IntakeOutcome;
  sync?: { issueId: string; restart: boolean };
  comment?: { issueId: string; projectId: string; body: string };
  /** Tipo fora da tabela, primeira vez: comentar direto e registrar. */
  unmapped?: { projectId: string };
}

/** Abre o tracker do tenant; nulo se não há integração conectada ou a credencial não serve. */
async function openTracker(
  deps: IssueIntakeDeps,
  tenantId: string,
): Promise<{ tracker: IssueTrackerProvider; integration: IntegrationRow } | null> {
  const integration = await deps.db.withTenant(tenantId, (tx) =>
    integrationsRepo.findIntegrationByProvider(tx, "jira"),
  );
  try {
    const tracker = await openIssueTracker(deps, tenantId, integration);
    return { tracker, integration: integration! };
  } catch {
    return null;
  }
}

/** Relê uma tarefa no tracker pela chave e decide a entrada. */
export async function intakeIssueByKey(
  deps: IssueIntakeDeps,
  data: IssueIntakeJobData,
  context: IntakeContext,
): Promise<IntakeResult> {
  const opened = await openTracker(deps, data.tenantId);
  if (!opened) return { status: "tracker_unavailable" };
  let issue: TrackerIssue;
  try {
    issue = await opened.tracker.getIssue(data.issueKey);
  } catch (error) {
    if (isIntegrationError(error) && error.code === "not_found") return { status: "not_found" };
    return { status: "tracker_unavailable" };
  }
  const outcome = await intakeTrackerIssue(deps, data.tenantId, opened, issue, context);
  return { status: "ok", outcome };
}

/** Decide e grava a entrada de uma tarefa já lida do tracker. */
export async function intakeTrackerIssue(
  deps: IssueIntakeDeps,
  tenantId: string,
  opened: { tracker: IssueTrackerProvider; integration: IntegrationRow },
  trackerIssue: TrackerIssue,
  context: IntakeContext,
): Promise<IntakeOutcome> {
  let after: AfterCommit;
  try {
    after = await apply(deps, tenantId, opened, trackerIssue, context);
  } catch (error) {
    // Duas entregas da mesma tarefa nova ao mesmo tempo: a segunda acha a linha que a primeira gravou. O mesmo
    // vale para a conta do responsável vinculada por outra pessoa no console enquanto esta entrada rodava.
    if (!isUniqueViolation(error)) throw error;
    after = await apply(deps, tenantId, opened, trackerIssue, context);
  }

  if (after.sync) {
    try {
      await deps.enqueueIssueSync(
        { tenantId, issueId: after.sync.issueId },
        after.sync.restart ? { restart: true } : undefined,
      );
    } catch (error) {
      // A tarefa ficou `pending`: a varredura `issues.sync.sweep` a reenfileira.
      deps.onError?.("sync", error);
    }
  }
  if (after.comment) await requestComment(deps, tenantId, after.comment);
  if (after.unmapped) {
    await commentUnmappedType(deps, tenantId, opened, trackerIssue, after.unmapped.projectId);
  }
  return after.outcome;
}

function apply(
  deps: IssueIntakeDeps,
  tenantId: string,
  opened: { tracker: IssueTrackerProvider; integration: IntegrationRow },
  trackerIssue: TrackerIssue,
  context: IntakeContext,
): Promise<AfterCommit> {
  const provider = opened.integration.provider;
  return deps.db.withTenant(tenantId, async (tx) => {
    // Travada até o commit: outra entrada ou transição da mesma tarefa espera esta terminar.
    const current = await issuesRepo.findByExternalId(tx, provider, trackerIssue.id, {
      lock: "update",
    });
    const project = current
      ? null
      : await projectsRepo.findProjectByKey(tx, trackerIssue.projectKey);
    const projectId = current?.projectId ?? project?.id ?? null;
    // Tarefa nova de projeto não mapeado (ou arquivado): fora da pipeline.
    if (!projectId || (!current && project?.archivedAt)) return { outcome: "ignored" };

    const hasOptInLabel = trackerIssue.labels.includes(OPT_IN_LABEL);
    const mappedType = mapTrackerIssueType(trackerIssue.issueType);
    // Tipo trocado por um fora da tabela: a tarefa que já está na pipeline segue com o tipo gravado.
    const issueType: IssueType | null = mappedType ?? current?.issueType ?? null;
    const validated =
      issueType && (current || hasOptInLabel)
        ? await validate(tx, opened.tracker, trackerIssue, projectId, issueType)
        : null;
    const plan = planIntake({
      current: current
        ? {
            state: current.state,
            dorResult: current.dorResult,
            dorMissingFields: current.dorMissingFields,
          }
        : null,
      hasOptInLabel,
      typeMapped: mappedType !== null,
      readiness: validated?.readiness ?? null,
      edited: context.edited,
      alreadySkipped:
        !current && hasOptInLabel && mappedType === null
          ? await eventsRepo.hasIntakeSkipped(tx, provider, trackerIssue.id)
          : false,
    });

    if (plan.action === "ignore") return { outcome: "ignored" };
    if (plan.action === "skip_unmapped") {
      return {
        outcome: "skipped_unmapped",
        ...(plan.firstTime ? { unmapped: { projectId } } : {}),
      };
    }

    const externalAssigneeId = trackerIssue.assignee?.accountId ?? null;
    const assigneeUserId = resolveKeptAssignee({
      current,
      externalAssigneeId,
      linkedUserId: await resolveAssignee(tx, tenantId, trackerIssue),
    });
    const validationPayload = (readiness: Readiness) => ({
      result: readiness.result,
      missingFields: readiness.missingFields,
      templateId: validated?.template?.id ?? null,
      templateVersion: validated?.template?.version ?? null,
      trigger: context.trigger,
    });
    const event = { tenantId, projectId };

    if (plan.action === "import") {
      const row = await issuesRepo.insertIssue(tx, {
        id: uuidv7(),
        tenantId,
        projectId,
        externalProvider: provider,
        externalId: trackerIssue.id,
        externalKey: trackerIssue.key,
        externalUrl: trackerIssue.url,
        title: trackerIssue.summary,
        issueType: issueType!,
        priority: trackerIssue.priority,
        assigneeUserId,
        externalAssigneeId,
        state: plan.state,
        dorResult: plan.readiness.result,
        dorMissingFields: plan.readiness.missingFields,
        externalUpdatedAt: trackerIssue.updatedAt,
        externalContentSha256: trackerContentSha256(trackerIssue),
      });
      await appendEvent(tx, {
        ...event,
        issueId: row.id,
        eventType: "issue.imported",
        ...(context.trigger === "webhook"
          ? { actorType: "webhook" as const, actorId: provider }
          : SYSTEM),
        payload: { issueType: row.issueType, state: row.state, trigger: context.trigger },
      });
      await appendEvent(tx, {
        ...event,
        issueId: row.id,
        eventType: "issue.dor_validated",
        ...SYSTEM,
        payload: validationPayload(plan.readiness),
      });
      const body = plan.comment ? intakeCommentText(plan.readiness, row.issueType) : null;
      return {
        outcome: "imported",
        sync: { issueId: row.id, restart: false },
        ...(body ? { comment: { issueId: row.id, projectId, body } } : {}),
      };
    }

    // Tarefa que já está na pipeline.
    const issue = current!;
    await deps.beforeApply?.(issue.id);
    const { deliveryId } = context;
    if (
      context.optInLabelRemoved &&
      !(
        deliveryId &&
        (await eventsRepo.hasIssueEventForDelivery(tx, {
          issueId: issue.id,
          eventType: "issue.opt_in_label_removed",
          deliveryId,
        }))
      )
    ) {
      await appendEvent(tx, {
        ...event,
        issueId: issue.id,
        eventType: "issue.opt_in_label_removed",
        actorType: "webhook",
        actorId: provider,
        payload: { state: issue.state, ...(deliveryId ? { deliveryId } : {}) },
      });
    }
    let dor = plan.readiness;
    let transitioned = false;
    if (plan.transitionTo) {
      const decision = decideTransition({
        from: issue.state,
        to: plan.transitionTo,
        actor: { type: "system" },
      });
      const moved = decision.ok
        ? await issuesRepo.applyTransition(tx, {
            issue,
            to: plan.transitionTo,
            effects: decision.effects,
            actor: SYSTEM,
            payload: { trigger: "dor" },
          })
        : null;
      // Outra transição mudou o estado antes: o resultado da DoR já não vale para o estado novo.
      if (moved) transitioned = true;
      else dor = null;
      // O PO ajustou a tarefa no tracker e a DoR passou: a mudança de escopo pendente fica resolvida, sem
      // decisão no console (feature 012).
      if (moved && plan.transitionTo === "ready") {
        const resolved = await scopeChangesRepo.resolvePendingInTracker(tx, issue.id);
        if (resolved) {
          await appendEvent(tx, {
            ...event,
            issueId: issue.id,
            eventType: "scope_change.decided",
            ...SYSTEM,
            payload: {
              scopeChangeId: resolved.id,
              feedbackId: resolved.feedbackId,
              status: resolved.status,
              hasNote: false,
            },
          });
        }
      }
    }
    // O `updated` do Jira muda também com status, labels (a nossa sincronização), responsável e comentários: a
    // data da edição, que o aviso "alterada depois da spec" compara, só anda quando o conteúdo muda. Sem hash
    // gravado (tarefa anterior à correção da 011), vale a data do tracker, como antes.
    const contentSha256 = trackerContentSha256(trackerIssue);
    await issuesRepo.updateMirror(tx, issue.id, {
      title: trackerIssue.summary,
      ...(mappedType ? { issueType: mappedType } : {}),
      priority: trackerIssue.priority,
      assigneeUserId,
      externalAssigneeId,
      externalUrl: trackerIssue.url,
      ...(issue.externalContentSha256 !== contentSha256
        ? { externalUpdatedAt: trackerIssue.updatedAt, externalContentSha256: contentSha256 }
        : {}),
      ...(dor ? { dorResult: dor.result, dorMissingFields: dor.missingFields } : {}),
    });
    if (dor && plan.recordValidation) {
      await appendEvent(tx, {
        ...event,
        issueId: issue.id,
        eventType: "issue.dor_validated",
        ...SYSTEM,
        payload: validationPayload(dor),
      });
    }
    const body = dor && plan.comment && issueType ? intakeCommentText(dor, issueType) : null;
    return {
      outcome: "updated",
      ...(transitioned ? { sync: { issueId: issue.id, restart: true } } : {}),
      ...(body ? { comment: { issueId: issue.id, projectId, body } } : {}),
    };
  });
}

/** DoR da tarefa contra o template efetivo do tipo no projeto (a sobreposição do projeto ou o padrão). */
async function validate(
  tx: Tx,
  tracker: IssueTrackerProvider,
  trackerIssue: TrackerIssue,
  projectId: string,
  issueType: IssueType,
): Promise<{ readiness: Readiness; template: { id: string; version: number } | null }> {
  const rows = await issueTemplatesRepo.listTemplates(tx, { projectId });
  const template =
    resolveEffectiveTemplates(
      rows.filter((row) => row.projectId === null),
      rows.filter((row) => row.projectId === projectId),
    ).find((row) => row.issueType === issueType) ?? null;
  const required = (template?.fields ?? [])
    .filter((field) => field.required)
    .map((field) => field.label);
  const readiness = evaluateReadiness({
    hasTemplate: template !== null,
    missingSections: template
      ? tracker.validateTemplate(trackerIssue, required).missingSections
      : [],
  });
  return { readiness, template: template ? { id: template.id, version: template.version } : null };
}

/**
 * Usuário vinculado à conta do responsável (ADR-0016): pela conta já vinculada ou, se o tracker expõe o e-mail,
 * pelo e-mail de um usuário ativo ainda sem conta e que não desvinculou a própria (o vínculo fica gravado). Sem
 * vínculo, quem decide se o responsável gravado continua é `resolveKeptAssignee`.
 */
async function resolveAssignee(
  tx: Tx,
  tenantId: string,
  trackerIssue: TrackerIssue,
): Promise<string | null> {
  const assignee = trackerIssue.assignee;
  if (!assignee) return null;
  const known = await identityRepo.findUserByTrackerAccount(tx, assignee.accountId);
  if (known) {
    // Vínculo anterior à feature 016: a tela Minha conta mostra o nome.
    if (known.issueTrackerAccountName === null) {
      await identityRepo.updateUser(tx, known.id, {
        issueTrackerAccountName: assignee.displayName,
      });
    }
    return known.id;
  }
  if (!assignee.email) return null;
  const linked = await identityRepo.linkTrackerAccount(tx, {
    accountId: assignee.accountId,
    accountName: assignee.displayName,
    email: assignee.email,
  });
  if (!linked) return null;
  await appendEvent(tx, {
    tenantId,
    eventType: "user.issue_tracker_account_linked",
    ...SYSTEM,
    // Nunca o e-mail, a conta nem o nome: são dados pessoais.
    payload: { userId: linked.id, provider: "jira" },
  });
  return linked.id;
}

/**
 * Pede o comentário ao job `issue.comment` e registra o pedido, sem o texto. Como na API: se o evento não for
 * gravado depois de o job entrar na fila, o job é retirado (ele espera 5 s antes de rodar), para nenhum
 * comentário sair sem registro.
 */
async function requestComment(
  deps: IssueIntakeDeps,
  tenantId: string,
  comment: { issueId: string; projectId: string; body: string },
): Promise<void> {
  const job: IssueCommentJobData = {
    tenantId,
    issueId: comment.issueId,
    commentId: uuidv7(),
    body: comment.body,
  };
  try {
    await deps.enqueueIssueComment(job);
  } catch (error) {
    // O estado e a DoR já estão gravados; o comentário volta a ser pedido quando a lista de campos mudar.
    deps.onError?.("comment", error);
    return;
  }
  try {
    await deps.db.withTenant(tenantId, (tx) =>
      appendEvent(tx, {
        tenantId,
        eventType: "issue.comment_requested",
        ...SYSTEM,
        projectId: comment.projectId,
        issueId: comment.issueId,
        payload: { commentId: job.commentId, length: comment.body.length, reason: "dor" },
      }),
    );
  } catch (error) {
    deps.onError?.("comment", error);
    try {
      await deps.cancelIssueComment(job);
    } catch (cancelError) {
      deps.onError?.("comment", cancelError);
    }
  }
}

/**
 * Tipo fora da tabela: a tarefa não tem linha em `issues`, então o comentário é publicado daqui, uma vez. O
 * evento só é gravado depois de o comentário sair: se o tracker falhar, a próxima entrega tenta de novo.
 */
async function commentUnmappedType(
  deps: IssueIntakeDeps,
  tenantId: string,
  opened: { tracker: IssueTrackerProvider; integration: IntegrationRow },
  trackerIssue: TrackerIssue,
  projectId: string,
): Promise<void> {
  try {
    await opened.tracker.addComment(
      trackerIssue.key,
      INTAKE_COMMENTS.unsupportedType(trackerIssue.issueType),
    );
    await deps.db.withTenant(tenantId, (tx) =>
      appendEvent(tx, {
        tenantId,
        eventType: "issue.intake_skipped",
        ...SYSTEM,
        projectId,
        payload: {
          provider: opened.integration.provider,
          externalId: trackerIssue.id,
          externalKey: trackerIssue.key,
          reason: "unmapped_type",
        },
      }),
    );
  } catch (error) {
    deps.onError?.("comment", error);
  }
}

/** Job `issue.intake`: revalidação pedida pela API (`POST /issues/{issueKey}/dor-validation`). */
export async function processIssueIntake(
  deps: IssueIntakeDeps,
  data: IssueIntakeJobData,
): Promise<IssueIntakeJobResult> {
  if (
    !isRecord(data) ||
    !isUuid(data.tenantId) ||
    typeof data.issueKey !== "string" ||
    !ISSUE_KEY.test(data.issueKey)
  ) {
    return { status: "not_found" };
  }
  const result = await intakeIssueByKey(
    deps,
    { tenantId: data.tenantId, issueKey: data.issueKey },
    { trigger: "api", edited: false },
  );
  return { status: result.status };
}

/**
 * Job `issues.intake.assigned` (o `/issue-pilot:list`): importa as tarefas atribuídas ao usuário no tracker,
 * com a label de opt-in, nos projetos mapeados, e revalida as dele que estão em `needs_info`/`ready`.
 */
export async function processAssignedIntake(
  deps: IssueIntakeDeps,
  data: AssignedIntakeJobData,
): Promise<AssignedIntakeJobResult> {
  if (!isRecord(data) || !isUuid(data.tenantId) || !isUuid(data.userId)) {
    return { status: "account_not_linked" };
  }
  const { tenantId, userId } = data;
  const context = await deps.db.withTenant(tenantId, async (tx) => {
    const user = await identityRepo.findUserById(tx, userId);
    if (!user || user.status !== "active" || !user.issueTrackerAccountId) return null;
    const pending = await issuesRepo.listIssues(tx, {
      projectIds: null,
      assigneeUserId: userId,
      states: ["needs_info", "ready"],
      page: 1,
      pageSize: REVALIDATE_LIMIT,
    });
    return {
      accountId: user.issueTrackerAccountId,
      projectKeys: await integrationsRepo.listMappedIssueTrackerProjectKeys(tx),
      pending: pending.rows,
    };
  });
  if (!context) return { status: "account_not_linked" };

  const opened = await openTracker(deps, tenantId);
  if (!opened) return { status: "tracker_unavailable" };
  const intake: IntakeContext = { trigger: "list", edited: false };
  const one = async (issue: TrackerIssue) => {
    try {
      await intakeTrackerIssue(deps, tenantId, opened, issue, intake);
    } catch (error) {
      // Uma tarefa com problema não impede as outras.
      deps.onError?.("issue", error);
    }
  };

  let assigned: TrackerIssue[] = [];
  if (context.projectKeys.length > 0) {
    try {
      assigned = await opened.tracker.listAssignedIssues(
        { accountId: context.accountId },
        { projectKeys: context.projectKeys, labels: [OPT_IN_LABEL] },
      );
    } catch {
      return { status: "tracker_unavailable" };
    }
  }
  for (const issue of assigned) await one(issue);

  // As que não vieram na busca (a label saiu, o projeto perdeu a chave) ainda são revalidadas.
  const seen = new Set(assigned.map((issue) => issue.id));
  for (const row of context.pending.filter((issue: IssueRow) => !seen.has(issue.externalId))) {
    try {
      await one(await opened.tracker.getIssue(row.externalKey));
    } catch (error) {
      if (!isIntegrationError(error)) deps.onError?.("issue", error);
    }
  }
  return { status: "ok" };
}
