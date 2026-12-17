// Quality gates (RF-022; feature 013, ADR-0017). Os gates rodam no Claude Code do dev; aqui o servidor guarda
// cada resultado e, com os quatro do mesmo commit, decide o estado da tarefa na mesma transação. O resultado é
// aceito como verdadeiro (ADR-0002): só se confere se ele combina com os próprios achados.
import { Inject, Injectable } from "@nestjs/common";
import {
  escalationComment,
  GATE_FINDING_SEVERITIES,
  GATE_MESSAGES,
  SPEC_MESSAGES,
  type GateRunInput,
  type GateRunList,
  type GateRunRecorded,
  type ListGateRunsQuery,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  gateRunsRepo,
  identityRepo,
  issuesRepo,
  specsRepo,
  type DbClient,
  type IssueRow,
  type Tx,
} from "@issue-pilot/db";
import {
  countedGateRuns,
  decideGateRound,
  decideTransition,
  invalidTransitionMessage,
  redactSecrets,
  validateGateRun,
  WORKFLOW_SYSTEM_ACTORS,
  type GateRoundDecision,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import { actorOf, type EventActor } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { CommentOutbox } from "../feedback/comment-outbox.js";
import { findExecutableIssue, findVisibleIssue, presentIssue } from "./issue-access.js";
import { toGateRun } from "./mappers.js";

const GATES_ACTOR: EventActor = { actorType: "system", actorId: WORKFLOW_SYSTEM_ACTORS.gates };

const redact = (value: string) => redactSecrets(value).text;

/**
 * O resumo e os achados sem segredos: o gitleaks já roda com `--redact`, mas o texto é escrito por um modelo e
 * vai para o banco, o status, o issue tracker e, depois, o PR.
 */
const redacted = (input: GateRunInput): GateRunInput => ({
  ...input,
  summary: redact(input.summary),
  findings: input.findings.map((finding) => ({
    ...finding,
    message: redact(finding.message),
    ...(finding.evidence ? { evidence: redact(finding.evidence) } : {}),
  })),
});

@Injectable()
export class GatesService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
  ) {}

  /** GET /issues/{issueKey}/gate-runs (listGateRuns). Sem `cycle`, o ciclo atual. */
  async list(auth: UserAuth, issueKey: string, query: ListGateRunsQuery): Promise<GateRunList> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findVisibleIssue(tx, auth, issueKey);
      const rows = await gateRunsRepo.listGateRuns(tx, issue.id, {
        cycle: query.cycle ?? issue.gateCycle,
        iteration: query.iteration,
      });
      return { data: rows.map(toGateRun) };
    });
  }

  /** POST /issues/{issueKey}/gate-runs (recordGateRun; MCP `record_gate_result`). */
  async record(auth: UserAuth, issueKey: string, raw: GateRunInput): Promise<GateRunRecorded> {
    const input = redacted(raw);
    const target = await this.db.withTenant(auth.tenantId, (tx) =>
      findExecutableIssue(tx, auth, issueKey),
    );
    const outbox = new CommentOutbox(this.queue, {
      tenantId: auth.tenantId,
      id: target.id,
      projectId: target.projectId,
    });
    try {
      const recorded = await this.db.withTenant(auth.tenantId, async (tx) => {
        // Com a linha travada: os dois últimos gates podem chegar juntos, e só um vê os quatro e decide.
        const issue = (await issuesRepo.findById(tx, target.id, { lock: "update" })) ?? target;
        await this.assertRecordable(tx, issue, input);
        const row = await gateRunsRepo.insertGateRun(tx, {
          id: uuidv7(),
          tenantId: auth.tenantId,
          issueId: issue.id,
          specVersion: input.specVersion,
          cycle: issue.gateCycle,
          iteration: input.iteration,
          agent: input.agent,
          result: input.result,
          // Os quatro gates do MVP são bloqueantes (D8).
          blocking: true,
          summary: input.summary,
          findings: input.findings,
          commitSha: input.commitSha,
          startedAt: new Date(input.startedAt),
          finishedAt: new Date(input.finishedAt),
        });
        if (!row) throw ApiError.conflict(GATE_MESSAGES.alreadyRecorded(input.agent));
        await appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: "gate.recorded",
          ...actorOf(auth),
          projectId: issue.projectId,
          issueId: issue.id,
          specVersion: input.specVersion,
          // Nunca o resumo nem os achados.
          payload: {
            agent: row.agent,
            result: row.result,
            cycle: row.cycle,
            iteration: row.iteration,
            commitSha: row.commitSha,
            findings: Object.fromEntries(
              GATE_FINDING_SEVERITIES.map((severity) => [
                severity,
                input.findings.filter((finding) => finding.severity === severity).length,
              ]),
            ),
          },
        });
        const runs = await gateRunsRepo.listGateRuns(tx, issue.id, { cycle: issue.gateCycle });
        const limit = auth.tenant.gateIterationLimit;
        const decision = decideGateRound({
          runs,
          cycle: issue.gateCycle,
          iteration: issue.gateIteration,
          limit,
        });
        if (!decision.decided) {
          return { gateRun: toGateRun(row), issue: await presentIssue(tx, issue), moved: false };
        }
        if (decision.to === "escalated") {
          const dev = await identityRepo.findUserById(tx, auth.userId);
          await outbox.add(tx, {
            reason: "escalated",
            actor: GATES_ACTOR,
            body: escalationComment({
              reason: decision.reason === "gate_error" ? "gate_error" : "limit_reached",
              limit,
              dev: dev?.name ?? "",
              runs: countedGateRuns(runs).map(toGateRun),
            }),
          });
        }
        const moved = await this.applyDecision(tx, issue, decision, limit);
        return { gateRun: toGateRun(row), issue: await presentIssue(tx, moved), moved: true };
      });
      // Depois do commit: o status e as labels do issue tracker seguem o mapeamento do tenant (worker).
      if (recorded.moved) {
        await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: target.id });
      }
      return { gateRun: recorded.gateRun, issue: recorded.issue };
    } catch (error) {
      await outbox.cancel();
      throw error;
    }
  }

  /** Estado, versão da spec, iteração e consistência do resultado com os achados. */
  private async assertRecordable(tx: Tx, issue: IssueRow, input: GateRunInput): Promise<void> {
    if (issue.state !== "quality_check") {
      throw ApiError.conflict(
        GATE_MESSAGES.gatesClosed(issue.externalKey, issue.state),
        "INVALID_TRANSITION",
      );
    }
    const spec = await specsRepo.findSpecByIssue(tx, issue.id);
    const currentVersion = spec?.spec.currentVersion ?? 0;
    if (input.specVersion !== currentVersion) {
      throw ApiError.conflict(SPEC_MESSAGES.staleOnSave(currentVersion), "STALE_SPEC_VERSION");
    }
    if (input.iteration !== issue.gateIteration) {
      throw ApiError.conflict(GATE_MESSAGES.staleIteration(issue.gateIteration));
    }
    const errors = validateGateRun(
      input,
      (spec?.current.acceptanceCriteria ?? []).map((criterion) => criterion.code),
    );
    if (errors.length > 0) {
      throw ApiError.validation(
        errors.join(" "),
        errors.map((message) => ({ field: "findings", message })),
      );
    }
  }

  private async applyDecision(
    tx: Tx,
    issue: IssueRow,
    decision: Extract<GateRoundDecision, { decided: true }>,
    limit: number,
  ): Promise<IssueRow> {
    const transition = decideTransition({
      from: issue.state,
      to: decision.to,
      actor: { type: "system" },
    });
    const moved = transition.ok
      ? await issuesRepo.applyTransition(tx, {
          issue,
          to: decision.to,
          effects: transition.effects,
          actor: GATES_ACTOR,
          payload: {
            trigger: "gates",
            iteration: issue.gateIteration,
            limit,
            reason: decision.reason,
          },
        })
      : null;
    if (!moved) {
      throw ApiError.conflict(
        invalidTransitionMessage(issue.state, decision.to),
        "INVALID_TRANSITION",
      );
    }
    return moved;
  }
}
