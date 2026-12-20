// Versões da spec, checkpoint 1 e validação de conflito (RF-017; feature 011).
// A spec é escrita pela IA no Claude Code do dev (ADR-0002); aqui o servidor confere o conteúdo, pede o
// veredito das regras ao worker (ADR-0007 e ADR-0014: a API enfileira e espera), grava a versão imutável e faz
// as duas transições que só existem por estas rotas: `spec_generating → spec_review` (salvar) e
// `spec_review → spec_approved` (aprovar o plano).
import { Inject, Injectable } from "@nestjs/common";
import {
  FEEDBACK_MESSAGES,
  SPEC_MESSAGES,
  specConflictText,
  specConflictTextTooLong,
  type ApprovalInput,
  type Issue,
  type RuleConflict,
  type RuleConflictCheck,
  type RuleConflictCheckInput,
  type Spec,
  type SpecVersion,
  type SpecVersionInput,
} from "@issue-pilot/contracts";
import { specContentSha256 } from "@issue-pilot/contracts/spec-hash";
import {
  appendEvent,
  feedbacksRepo,
  issuesRepo,
  overridesRepo,
  specsRepo,
  type DbClient,
  type IssueRow,
  type Tx,
} from "@issue-pilot/db";
import {
  decidePlanApproval,
  decideTransition,
  invalidTransitionMessage,
  planSpecSave,
  ruleConflictVerdict,
  validateSpecVersion,
  type RuleConflictFinding,
  type RuleConflictJobResult,
  type RuleConflictSubject,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { EventActor } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { RateLimiter } from "../../common/rate-limit/rate-limiter.js";
import type { AppConfig } from "../../config.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { APP_CONFIG, DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { ConfigHealthService } from "../config-health/config-health.service.js";
import { feedbackApplications } from "../feedback/presenter.js";
import { findExecutableIssue, findVisibleIssue, presentIssue } from "../workflow/issue-access.js";
import { toSpec, toSpecVersion } from "./mappers.js";
import { findIssueRepository } from "./spec-context.service.js";

const invalidTransition = (from: IssueRow["state"], to: IssueRow["state"]) =>
  ApiError.conflict(invalidTransitionMessage(from, to), "INVALID_TRANSITION");

const toConflict = (finding: RuleConflictFinding): RuleConflict => ({
  source: "rule",
  document: null,
  ruleVersionId: finding.ruleVersionId,
  ruleTitle: finding.ruleTitle,
  ruleVersion: finding.ruleVersion,
  severity: finding.severity,
  explanation: finding.explanation,
});

@Injectable()
export class SpecsService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly limiter: RateLimiter,
    private readonly health: ConfigHealthService,
  ) {}

  /** GET /issues/{issueKey}/spec (getSpec). */
  async current(auth: UserAuth, issueKey: string): Promise<Spec> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findVisibleIssue(tx, auth, issueKey);
      const spec = await specsRepo.findSpecByIssue(tx, issue.id);
      if (!spec) throw ApiError.notFound();
      return toSpec(issue.externalKey, spec);
    });
  }

  /** GET /issues/{issueKey}/spec/versions/{version} (getSpecVersion). */
  async version(auth: UserAuth, issueKey: string, version: number): Promise<SpecVersion> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findVisibleIssue(tx, auth, issueKey);
      const row = await specsRepo.findSpecVersion(tx, issue.id, version);
      if (!row) throw ApiError.notFound();
      return toSpecVersion(row);
    });
  }

  /** POST /rule-conflict-checks (checkRuleConflict; MCP `check_rule_conflict`). */
  async checkConflict(auth: UserAuth, input: RuleConflictCheckInput): Promise<RuleConflictCheck> {
    const issue = await this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await findExecutableIssue(tx, auth, input.issueKey);
      await findIssueRepository(tx, auth, found, input.repositoryId);
      return found;
    });
    const result = await this.runConflictCheck(
      auth,
      issue,
      input.repositoryId,
      input.subject,
      input.text,
    );
    // Com `subject: feedback` (feature 012) o worker também compara com os trechos da base de conhecimento
    // (um trecho contrariado barra como regra blocker) e com os critérios de aceite; com `spec`, só regras.
    const conflicts: RuleConflict[] = [
      ...result.conflicts.map(toConflict),
      ...(result.documentConflicts ?? []).map(
        (conflict): RuleConflict => ({
          source: "document",
          ruleVersionId: null,
          ruleTitle: null,
          ruleVersion: null,
          document: {
            documentId: conflict.documentId,
            documentVersionId: conflict.documentVersionId,
            title: conflict.title,
            version: conflict.version,
          },
          severity: "blocker",
          explanation: conflict.explanation,
        }),
      ),
    ];
    return {
      verdict: ruleConflictVerdict(conflicts),
      conflicts,
      scopeChange: result.scopeChange ?? {
        detected: false,
        affectedAcceptanceCriteria: [],
        explanation: null,
      },
    };
  }

  /** POST /issues/{issueKey}/spec/versions (saveSpecVersion; MCP `save_spec`). */
  async save(auth: UserAuth, issueKey: string, input: SpecVersionInput): Promise<Spec> {
    // Antes do veredito (que custa uma chamada de IA): acesso, estado, versão base, conteúdo e fontes.
    const { issue, validation } = await this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await findExecutableIssue(tx, auth, issueKey);
      await findIssueRepository(tx, auth, found, input.repositoryId);
      await this.savePlan(tx, found, input.feedbackId ?? null);
      const spec = await specsRepo.findSpecByIssue(tx, found.id);
      const currentVersion = spec?.spec.currentVersion ?? 0;
      if (input.baseVersion !== currentVersion) throw staleOnSave(currentVersion);
      const checked = validateSpecVersion(input, spec?.tasks ?? []);
      // O texto julgado tem o limite do `POST /rule-conflict-checks`: acima dele, o modelo não julga de uma vez
      // (e a pré-checagem da mesma spec seria recusada).
      const errors = [
        ...(checked.ok ? [] : checked.errors),
        ...(specConflictTextTooLong(input)
          ? [{ field: "contentMd", message: SPEC_MESSAGES.specTooLong }]
          : []),
      ];
      if (!checked.ok || errors.length > 0) {
        throw ApiError.validation(errors.map((error) => error.message).join(" "), errors);
      }
      const missing = [
        ...(await specsRepo.missingRuleVersionIds(tx, input.sources.ruleVersionIds)),
        ...(await specsRepo.missingDocumentVersionIds(tx, input.sources.documentVersionIds)),
      ];
      if (missing.length > 0) {
        throw ApiError.validation(SPEC_MESSAGES.unknownSources, [
          { field: "sources", message: SPEC_MESSAGES.unknownSources },
        ]);
      }
      return { issue: found, validation: checked };
    });
    // Pendência bloqueante na configuração (422 `CONFIG_INCOMPLETE`, feature 008), como no contexto: quem salva
    // sem ter lido o contexto também é recusado. A versão do plugin só chega pelo contexto.
    await this.health.assertNoBlocking(auth.tenantId, input.repositoryId);

    // O veredito cobre o `spec.md` e também os critérios e as tarefas novas, que vão para o `plan.json` (é ele
    // que a implementação segue). A pré-checagem do MCP server monta o mesmo texto: o veredito guardado serve.
    const conflicts = await this.judge(
      auth,
      issue,
      input.repositoryId,
      "spec",
      specConflictText(input),
    );
    // As regras com override aprovado para o feedback que esta versão aplica não barram (ADR-0015; versão
    // exata da regra: outra regra, ou a mesma com versão nova, continua barrando).
    const overridden = input.feedbackId
      ? await this.db.withTenant(auth.tenantId, (tx) =>
          overriddenRuleVersionIds(tx, input.feedbackId!),
        )
      : new Set<string>();
    const blockers = conflicts.filter(
      (conflict) => conflict.severity === "blocker" && !overridden.has(conflict.ruleVersionId),
    );
    if (blockers.length > 0) {
      throw new ApiError(
        422,
        "RULE_CONFLICT",
        SPEC_MESSAGES.ruleConflict(blockers),
        undefined,
        undefined,
        { conflicts: blockers.map(toConflict) },
      );
    }

    const version = input.baseVersion + 1;
    const { plan } = validation;
    // O `plan.json` é do servidor: a chave, a versão e o plano resultante não vêm do cliente.
    const planJson = {
      ...input.planJson,
      issueKey: issue.externalKey,
      specVersion: version,
      tasks: plan.tasks,
    };
    // O ator é o agente `spec-writer` em nome do dev, com ou sem o header: esta rota é o "salvar" dele.
    const actor: EventActor = {
      actorType: "agent",
      actorId: "spec-writer",
      onBehalfOfUserId: auth.userId,
    };
    const added = new Set(plan.added);
    const saved = await this.db.withTenant(auth.tenantId, async (tx) => {
      // Com a linha travada: outra sessão pode ter salvo enquanto esta esperava o veredito.
      const locked = await issuesRepo.findById(tx, issue.id, { lock: "update" });
      if (!locked) throw invalidTransition(issue.state, "spec_review");
      // De novo com a linha travada: o estado e o feedback podem ter mudado durante a espera.
      const { transition } = await this.savePlan(tx, locked, input.feedbackId ?? null, {
        lock: true,
      });
      // O repositório pode ter sido desvinculado (ou mudado de projeto) durante a espera pelo veredito. A linha
      // fica travada em `share` até o commit: um desvínculo concorrente espera, e a versão não aponta para um
      // repositório apagado (`spec_versions.repository_id` não tem FK).
      await findIssueRepository(tx, auth, locked, input.repositoryId, { lock: "share" });
      // O delta do feedback do checkpoint 2 leva a tarefa a `implementing` em nome do dev (spec 012, P4); o do
      // pedido do revisor é salvo com a tarefa já em `implementing`, sem transição (spec 014, P1); nos outros
      // casos é o "salvar" do `spec-writer`, que volta a `spec_review`.
      const transitionActor: EventActor =
        transition?.actor === "user" ? { actorType: "user", actorId: auth.userId } : actor;
      const decision = transition
        ? decideTransition({
            from: locked.state,
            to: transition.to,
            actor:
              transition.actor === "user"
                ? { type: "user" }
                : { type: "agent", agent: "spec-writer" },
          })
        : null;
      if (transition && !decision?.ok) throw invalidTransition(locked.state, transition.to);
      const inserted = await specsRepo.insertSpecVersion(tx, {
        specId: uuidv7(),
        versionId: uuidv7(),
        tenantId: auth.tenantId,
        issueId: issue.id,
        baseVersion: input.baseVersion,
        repositoryId: input.repositoryId,
        contentMd: input.contentMd,
        planJson,
        contentSha256: specContentSha256(input.contentMd, planJson),
        acceptanceCriteria: input.acceptanceCriteria,
        sources: input.sources,
        createdBy: auth.userId,
        createdFromFeedbackId: input.feedbackId ?? null,
        addedTasks: plan.tasks
          .filter((task) => added.has(task.code))
          .map((task) => ({
            id: uuidv7(),
            code: task.code,
            description: task.description,
            coversAcceptanceCriteria: task.coversAcceptanceCriteria,
            expectedTests: task.expectedTests,
          })),
        invalidatedCodes: plan.invalidated,
      });
      if (!inserted) {
        const current = await specsRepo.findSpecByIssue(tx, issue.id);
        throw staleOnSave(current?.spec.currentVersion ?? 0);
      }
      if (
        input.feedbackId &&
        !(await feedbacksRepo.setResultingSpecVersion(tx, input.feedbackId, version))
      ) {
        throw feedbackNotApplicable();
      }
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "spec.version_created",
        ...actor,
        projectId: issue.projectId,
        issueId: issue.id,
        specVersion: version,
        ruleVersionIds: input.sources.ruleVersionIds,
        // Nunca o conteúdo da spec.
        payload: {
          repositoryId: input.repositoryId,
          baseVersion: input.baseVersion,
          tasksAdded: plan.added.length,
          tasksInvalidated: plan.invalidated.length,
          warningRuleVersionIds: conflicts
            .filter((conflict) => conflict.severity === "warning")
            .map((conflict) => conflict.ruleVersionId),
          ...(input.feedbackId
            ? {
                feedbackId: input.feedbackId,
                overriddenRuleVersionIds: conflicts
                  .filter((conflict) => overridden.has(conflict.ruleVersionId))
                  .map((conflict) => conflict.ruleVersionId),
              }
            : {}),
        },
      });
      if (transition && decision?.ok) {
        const row = await issuesRepo.applyTransition(tx, {
          issue: locked,
          to: transition.to,
          effects: decision.effects,
          actor: transitionActor,
          payload: {
            trigger: transition.actor === "user" ? "feedback" : "spec_saved",
            specVersion: version,
            ...(input.feedbackId ? { feedbackId: input.feedbackId } : {}),
          },
        });
        if (!row) throw invalidTransition(locked.state, transition.to);
      }
      return {
        spec: toSpec(issue.externalKey, (await specsRepo.findSpecByIssue(tx, issue.id))!),
        moved: transition !== null,
      };
    });
    // Depois do commit: o status e as labels do Jira seguem o mapeamento do tenant (worker).
    if (saved.moved) await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: issue.id });
    return saved.spec;
  }

  /**
   * O que este `save_spec` pode fazer no estado da tarefa (`planSpecSave`, do domínio). Sem feedback, só em
   * `spec_generating`. Com `feedbackId`, o feedback precisa ser desta tarefa e estar pendente de aplicação
   * (409 `CONFLICT` se não); o do checkpoint 2 é salvo com a tarefa em `impl_review`.
   */
  private async savePlan(
    tx: Tx,
    issue: IssueRow,
    feedbackId: string | null,
    options: { lock?: boolean } = {},
  ) {
    let feedback = null;
    if (feedbackId) {
      const row = await feedbacksRepo.findFeedback(
        tx,
        feedbackId,
        options.lock ? { lock: "update" } : {},
      );
      if (!row || row.issueId !== issue.id) throw feedbackNotApplicable();
      const [application] = await feedbackApplications(tx, issue, [row]);
      feedback = {
        pending: application!.pending,
        release: application!.release,
        checkpoint: row.checkpoint,
      };
    }
    const plan = planSpecSave({ issueState: issue.state, feedback });
    if (plan.ok) return plan;
    if (plan.error === "invalid_state") throw invalidTransition(issue.state, "spec_review");
    throw feedbackNotApplicable();
  }

  /**
   * POST /issues/{issueKey}/approvals com `plan` (checkpoint 1). A rota fica no módulo `pull-requests`, que
   * trata os outros dois checkpoints (feature 014).
   */
  async approve(auth: UserAuth, issueKey: string, input: ApprovalInput): Promise<Issue> {
    const approved = await this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await findExecutableIssue(tx, auth, issueKey);
      const issue = (await issuesRepo.findById(tx, found.id, { lock: "update" })) ?? found;
      const spec = await specsRepo.findSpecByIssue(tx, issue.id);
      const decision = decidePlanApproval({
        state: issue.state,
        currentVersion: spec?.spec.currentVersion ?? null,
        specVersion: input.specVersion,
      });
      if (!decision.ok) {
        if (decision.error === "stale") throw staleOnApprove(decision.currentVersion);
        throw invalidTransition(issue.state, "spec_approved");
      }
      // Quem aprova um checkpoint é sempre a pessoa, mesmo quando a chamada traz o header de um agente.
      const transition = decideTransition({
        from: issue.state,
        to: "spec_approved",
        actor: { type: "user" },
      });
      if (!transition.ok) throw invalidTransition(issue.state, "spec_approved");
      const actor: EventActor = { actorType: "user", actorId: auth.userId };
      if (!(await specsRepo.approveSpec(tx, issue.id, input.specVersion))) {
        const current = await specsRepo.findSpecByIssue(tx, issue.id);
        throw staleOnApprove(current?.spec.currentVersion ?? input.specVersion);
      }
      const row = await issuesRepo.applyTransition(tx, {
        issue,
        to: "spec_approved",
        effects: transition.effects,
        actor,
        payload: { trigger: "checkpoint", checkpoint: input.checkpoint, specVersion: input.specVersion },
      });
      if (!row) throw invalidTransition(issue.state, "spec_approved");
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "checkpoint.approved",
        ...actor,
        projectId: issue.projectId,
        issueId: issue.id,
        specVersion: input.specVersion,
        payload: { checkpoint: input.checkpoint, approverId: auth.userId },
      });
      return presentIssue(tx, row);
    });
    await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: approved.id });
    return approved;
  }

  /**
   * Pede o veredito ao worker e espera. Sem resposta (fila, prazo ou IA indisponível) → 503. Antes, o limite
   * por usuário (429): cada texto novo é uma chamada paga à Claude API, e o veredito guardado só vale para o
   * mesmo texto. Vem depois das recusas baratas (acesso, estado, conteúdo), que não gastam o limite.
   */
  private async judge(
    auth: UserAuth,
    issue: IssueRow,
    repositoryId: string,
    subject: RuleConflictSubject,
    text: string,
  ): Promise<RuleConflictFinding[]> {
    return (await this.runConflictCheck(auth, issue, repositoryId, subject, text)).conflicts;
  }

  /**
   * O veredito completo do worker (regras e, no feedback, trechos da base e mudança de escopo), com o mesmo
   * limite por usuário. Usado também pelo envio de feedback (módulo `feedback`), com o texto de 503 dele.
   */
  async runConflictCheck(
    auth: UserAuth,
    issue: IssueRow,
    repositoryId: string,
    subject: RuleConflictSubject,
    text: string,
    unavailableMessage: string = SPEC_MESSAGES.conflictCheckUnavailable,
  ): Promise<Extract<RuleConflictJobResult, { status: "ok" }>> {
    await this.limiter.hit(
      "rule-conflict",
      auth.userId,
      this.config.rateLimits.ruleConflictPerUserPerMinute,
      SPEC_MESSAGES.conflictCheckRateLimited,
    );
    const result = await this.queue.runRuleConflictCheck({
      tenantId: auth.tenantId,
      issueId: issue.id,
      repositoryId,
      subject,
      text,
    });
    if (result.status !== "ok") throw ApiError.serviceUnavailable(unavailableMessage);
    return result;
  }
}

const feedbackNotApplicable = () => ApiError.conflict(FEEDBACK_MESSAGES.notApplicable);

/** Versões de regra com override aprovado para o feedback (só quando ele foi liberado por override). */
async function overriddenRuleVersionIds(tx: Tx, feedbackId: string): Promise<Set<string>> {
  const feedback = await feedbacksRepo.findFeedback(tx, feedbackId);
  if (feedback?.outcome !== "overridden") return new Set();
  const overrides = await overridesRepo.listByFeedbackIds(tx, [feedbackId]);
  return new Set(
    overrides.flatMap((row) =>
      row.status === "approved" && row.ruleVersionId ? [row.ruleVersionId] : [],
    ),
  );
}

const staleOnSave = (current: number) =>
  ApiError.conflict(SPEC_MESSAGES.staleOnSave(current), "STALE_SPEC_VERSION");

const staleOnApprove = (current: number) =>
  ApiError.conflict(SPEC_MESSAGES.staleOnApprove(current), "STALE_SPEC_VERSION");
