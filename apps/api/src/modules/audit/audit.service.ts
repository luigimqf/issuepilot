import { Inject, Injectable } from "@nestjs/common";
import {
  AUDIT_MESSAGES,
  AUDIT_PAYLOAD_PERSON_KEYS,
  GATE_AGENTS,
  type AuditActorList,
  type AuditEventDetail,
  type AuditEventList,
  type AuditEventListQuery,
  type GateAgent,
} from "@issue-pilot/contracts";
import {
  eventsRepo,
  feedbacksRepo,
  gateRunsRepo,
  identityRepo,
  issuesRepo,
  overridesRepo,
  projectsRepo,
  scopeChangesRepo,
  type AuditEventRow,
  type DbClient,
  type IssueRow,
  type Tx,
} from "@issue-pilot/db";
import { auditVisibility, type AuditVisibility } from "@issue-pilot/domain";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";
import { presentFeedbacks, presentOverrides, presentScopeChanges } from "../feedback/presenter.js";
import { toGateRun } from "../workflow/mappers.js";
import {
  presentEvents,
  toAuditFeedback,
  toAuditOverride,
  toAuditRule,
  toAuditScopeChange,
  UUID,
} from "./presenter.js";

const uuidIn = (payload: Record<string, unknown>, key: string): string | null => {
  const value = payload[key];
  return typeof value === "string" && UUID.test(value) ? value : null;
};

const intIn = (payload: Record<string, unknown>, key: string): number | null => {
  const value = payload[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
};

/**
 * Trilha de auditoria (feature 015, RF-025; ADR-0019). Só leitura. O escopo de quem lê sai das permissões
 * (`auditVisibility`, do domínio) e é aplicado pelo repositório, na lista e no detalhe.
 */
@Injectable()
export class AuditService {
  constructor(@Inject(DB_CLIENT) private readonly db: DbClient) {}

  /** O guard já barrou quem não tem `audit.read` em lugar nenhum. */
  private visibilityOf(auth: UserAuth): AuditVisibility {
    const visibility = auditVisibility(auth.permissions);
    if (!visibility) throw ApiError.forbidden();
    return visibility;
  }

  /** GET /audit-events (listAuditEvents). */
  async list(auth: UserAuth, query: AuditEventListQuery): Promise<AuditEventList> {
    const visibility = this.visibilityOf(auth);
    return this.db.withTenant(auth.tenantId, async (tx) => {
      if (query.projectId) await this.assertProject(tx, visibility, query.projectId);
      const { rows, total } = await eventsRepo.listAuditEvents(tx, {
        visibility,
        issueKey: query.issueKey,
        projectId: query.projectId,
        actorId: query.actorId,
        eventType: query.eventType,
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
        // A linha do tempo de uma tarefa se lê do começo; a trilha inteira, do que acabou de acontecer.
        order: query.order ?? (query.issueKey ? "asc" : "desc"),
        limit: query.pageSize,
        offset: (query.page - 1) * query.pageSize,
      });
      const { events } = await presentEvents(tx, rows);
      return { data: events, meta: { page: query.page, pageSize: query.pageSize, total } };
    });
  }

  /** GET /audit-events/actors (listAuditActors): as pessoas da trilha que quem lê enxerga, pelo nome. */
  async actors(auth: UserAuth): Promise<AuditActorList> {
    const visibility = this.visibilityOf(auth);
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const ids = await eventsRepo.listAuditActorUserIds(tx, visibility);
      const users = await identityRepo.listUsersByIds(tx, ids);
      return {
        // As desativadas continuam na lista (têm eventos na trilha), depois das ativas.
        data: users
          .map((user) => ({ id: user.id, name: user.name, active: user.status === "active" }))
          .sort(
            (a, b) =>
              Number(b.active) - Number(a.active) ||
              a.name.localeCompare(b.name, "pt-BR") ||
              a.id.localeCompare(b.id),
          ),
      };
    });
  }

  /** Projeto fora do escopo de quem lê, ou que não existe: 404, como nas outras rotas. */
  private async assertProject(tx: Tx, visibility: AuditVisibility, projectId: string) {
    const visible = visibility.kind === "all" || visibility.projectIds.includes(projectId);
    if (!visible || !(await projectsRepo.findProject(tx, projectId)))
      throw ApiError.notFound(AUDIT_MESSAGES.projectNotFound);
  }

  /** GET /audit-events/{eventId} (getAuditEvent): o evento com o que ele cita resolvido. */
  async get(auth: UserAuth, eventId: string): Promise<AuditEventDetail> {
    const visibility = this.visibilityOf(auth);
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const row = await eventsRepo.findAuditEvent(tx, eventId, visibility);
      if (!row) throw ApiError.notFound(AUDIT_MESSAGES.eventNotFound);
      const { events, ruleVersions } = await presentEvents(tx, [row]);
      const issue = row.issueId ? await issuesRepo.findById(tx, row.issueId) : null;
      const override = await this.overrideOf(tx, row);
      const scopeChange = await this.scopeChangeOf(tx, row);
      return {
        ...events[0]!,
        issue: issue ? { key: issue.externalKey, externalUrl: issue.externalUrl } : null,
        rules: (row.ruleVersionIds ?? []).flatMap((id) => {
          const version = ruleVersions.get(id);
          return version ? [toAuditRule(version)] : [];
        }),
        people: await this.peopleOf(tx, row),
        feedback: await this.feedbackOf(tx, row, issue),
        override,
        scopeChange,
        gateRun: await this.gateRunOf(tx, row),
      };
    });
  }

  /** Usuários do tenant citados no payload pelo id, com o nome atual (a tela mostra o nome, não o id). */
  private async peopleOf(tx: Tx, row: AuditEventRow) {
    const ids = AUDIT_PAYLOAD_PERSON_KEYS.flatMap((key) => uuidIn(row.payload, key) ?? []);
    if (ids.length === 0) return [];
    const users = await identityRepo.listUsersByIds(tx, [...new Set(ids)]);
    return users.map((user) => ({ id: user.id, name: user.name }));
  }

  /** O feedback que o evento cita (`payload.feedbackId`), se for da tarefa do evento. */
  private async feedbackOf(tx: Tx, row: AuditEventRow, issue: IssueRow | null) {
    const feedbackId = uuidIn(row.payload, "feedbackId");
    if (!feedbackId || !issue) return null;
    const feedback = await feedbacksRepo.findFeedback(tx, feedbackId);
    if (!feedback || feedback.issueId !== issue.id) return null;
    const [presented] = await presentFeedbacks(tx, issue, [feedback]);
    return presented ? toAuditFeedback(presented) : null;
  }

  private async overrideOf(tx: Tx, row: AuditEventRow) {
    const overrideId = uuidIn(row.payload, "overrideId");
    if (!overrideId) return null;
    const view = await overridesRepo.findOverride(tx, overrideId);
    if (!view || view.issue.id !== row.issueId) return null;
    const [presented] = await presentOverrides(tx, [view]);
    return presented ? toAuditOverride(presented) : null;
  }

  private async scopeChangeOf(tx: Tx, row: AuditEventRow) {
    const scopeChangeId = uuidIn(row.payload, "scopeChangeId");
    if (!scopeChangeId) return null;
    const view = await scopeChangesRepo.findScopeChange(tx, scopeChangeId);
    if (!view || view.issue.id !== row.issueId) return null;
    const [presented] = await presentScopeChanges(tx, [view]);
    return presented ? toAuditScopeChange(presented) : null;
  }

  /** `gate.recorded` só leva o gate, o ciclo, a iteração e o commit: o resumo e os achados ficam em `gate_runs`. */
  private async gateRunOf(tx: Tx, row: AuditEventRow) {
    if (row.eventType !== "gate.recorded" || !row.issueId) return null;
    const { agent, commitSha } = row.payload;
    const cycle = intIn(row.payload, "cycle");
    const iteration = intIn(row.payload, "iteration");
    if (
      typeof agent !== "string" ||
      !(GATE_AGENTS as readonly string[]).includes(agent) ||
      typeof commitSha !== "string" ||
      cycle === null ||
      iteration === null
    )
      return null;
    const run = await gateRunsRepo.findGateRun(tx, {
      issueId: row.issueId,
      agent: agent as GateAgent,
      cycle,
      iteration,
      commitSha,
    });
    return run ? toGateRun(run) : null;
  }
}
