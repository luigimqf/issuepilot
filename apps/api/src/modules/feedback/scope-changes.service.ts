// Mudanças de escopo e a decisão de quem tem `scope_changes.approve` (RF-020; feature 012): o PO, ou o Tech
// Lead quando o tenant configura `po_or_tech_lead` (as permissões efetivas já consideram a configuração). A
// decisão é sempre gravada. Com a tarefa ainda em `needs_info` e a Definition of Ready passando (spec 012, P8),
// a aprovação a leva a `ready` e a recusa a devolve ao checkpoint de onde veio o feedback (2026-12-17). A resolução pela edição no tracker é da entrada (worker).
import { Inject, Injectable } from "@nestjs/common";
import {
  FEEDBACK_LIMITS,
  FEEDBACK_MESSAGES,
  type ScopeChange,
  type ScopeChangeDecisionInput,
  type ScopeChangeStatus,
} from "@issue-pilot/contracts";
import { appendEvent, issuesRepo, scopeChangesRepo, type DbClient } from "@issue-pilot/db";
import { can, decideScopeChange, decideTransition, hasAccessToProject } from "@issue-pilot/domain";
import { ApiError } from "../../common/errors/api-error.js";
import type { EventActor } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { projectsWithPermission } from "./overrides.service.js";
import { presentScopeChanges } from "./presenter.js";

const alreadyDecided = () => ApiError.conflict(FEEDBACK_MESSAGES.scopeChangeAlreadyDecided);

@Injectable()
export class ScopeChangesService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
  ) {}

  /** GET /scope-changes (listScopeChanges): só as dos projetos em que o usuário tem a permissão. */
  async list(auth: UserAuth, status?: ScopeChangeStatus): Promise<{ data: ScopeChange[] }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const views = await scopeChangesRepo.listScopeChanges(tx, {
        status,
        projectIds: projectsWithPermission(auth.permissions, "scope_changes.approve"),
        limit: FEEDBACK_LIMITS.list,
      });
      return { data: await presentScopeChanges(tx, views) };
    });
  }

  /** POST /scope-changes/{scopeChangeId}/decision (decideScopeChange): tela Aprovações pendentes. */
  async decide(
    auth: UserAuth,
    scopeChangeId: string,
    input: ScopeChangeDecisionInput,
  ): Promise<ScopeChange> {
    // Quem decide é sempre a pessoa do console.
    const actor: EventActor = { actorType: "user", actorId: auth.userId };
    const note = input.note?.trim() || null;
    let moved = false;
    const result = await this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await scopeChangesRepo.findScopeChange(tx, scopeChangeId);
      if (!found || !hasAccessToProject(auth.permissions, found.issue.projectId)) {
        throw ApiError.notFound();
      }
      if (!can(auth.permissions, "scope_changes.approve", found.issue.projectId)) {
        throw ApiError.forbidden();
      }
      // A tarefa primeiro, depois a mudança: a decisão vale para o estado de agora.
      const issue = (await issuesRepo.findById(tx, found.issue.id, { lock: "update" }))!;
      const { scopeChange, feedback } = (await scopeChangesRepo.findScopeChange(tx, scopeChangeId, {
        lock: "update",
      }))!;
      const decision = decideScopeChange({
        status: scopeChange.status,
        decision: input.decision,
        issueState: issue.state,
        dorResult: issue.dorResult,
        returnState: scopeChange.returnState,
      });
      if (!decision.ok) throw alreadyDecided();
      const row = await scopeChangesRepo.decideScopeChange(tx, scopeChange.id, {
        status: decision.status,
        decidedBy: auth.userId,
        note,
      });
      if (!row) throw alreadyDecided();
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "scope_change.decided",
        ...actor,
        projectId: issue.projectId,
        issueId: issue.id,
        // A nota é texto do usuário: fica só na mudança.
        payload: {
          scopeChangeId: row.id,
          feedbackId: row.feedbackId,
          status: row.status,
          hasNote: note !== null,
        },
      });
      let current = issue;
      if (decision.to) {
        const transition = decideTransition({
          from: issue.state,
          to: decision.to,
          actor: { type: "scope_approver" },
        });
        const next = transition.ok
          ? await issuesRepo.applyTransition(tx, {
              issue,
              to: decision.to,
              effects: transition.effects,
              actor,
              payload: {
                trigger: "scope_decision",
                scopeChangeId: row.id,
                decision: row.status,
              },
            })
          : null;
        if (next) {
          current = next;
          moved = true;
        }
      }
      const [presented] = await presentScopeChanges(tx, [
        { scopeChange: row, feedback, issue: current },
      ]);
      return { presented: presented!, issueId: issue.id };
    });
    // Depois do commit: o status e as labels do Jira seguem o mapeamento do tenant (worker).
    if (moved) await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: result.issueId });
    return result.presented;
  }
}
