// Regras da empresa (RF-009, feature 005): `rules` guarda o estado atual e `rule_versions` os retratos
// imutáveis. Criar grava a versão 1 já ativa; editar grava a versão seguinte; aprovar, recusar e arquivar só
// mudam o status. Depois do commit de uma versão nova ou de uma aprovação, a checagem de consistência
// regra × regra é enfileirada para o worker (ADR-0007).
import { Inject, Injectable } from "@nestjs/common";
import {
  RULE_MESSAGES,
  type ListRulesQuery,
  type PageMeta,
  type Rule,
  type RuleDecisionAction,
  type RuleInput,
  type RuleVersion,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  consistencyFindingsRepo,
  projectsRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type OpenRuleFinding,
  type RuleView,
  type Tx,
} from "@issue-pilot/db";
import {
  canEditRule,
  canManageRuleScope,
  canReadRuleScope,
  decideRule,
  DomainError,
  hasAccessToProject,
  projectsVisibleTo,
  ruleContentChanges,
  ruleDecisionSource,
  ruleEventPayload,
  type RuleConsistencyJobData,
  type RuleEventType,
  type RuleScope,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { RuleConsistencyQueue } from "../../infra/queues.js";
import { DB_CLIENT, RULE_CONSISTENCY_QUEUE } from "../../infra/tokens.js";
import { toRule, toRuleVersion } from "./mappers.js";

const DECISION_EVENTS: Record<RuleDecisionAction, RuleEventType> = {
  approve: "rule.approved",
  reject: "rule.rejected",
  archive: "rule.archived",
};

@Injectable()
export class RulesService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(RULE_CONSISTENCY_QUEUE) private readonly queue: RuleConsistencyQueue,
  ) {}

  /**
   * Regras que o usuário pode ler: as de tenant e as dos projetos que ele enxerga (com os repositórios
   * deles). Com `effectiveForRepositoryId`, só as ativas que valem para o repositório (MCP `get_rules`).
   */
  async list(auth: UserAuth, query: ListRulesQuery): Promise<{ data: Rule[]; meta: PageMeta }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { rows, total } = query.effectiveForRepositoryId
        ? await this.effectiveRules(tx, auth, query.effectiveForRepositoryId, query)
        : await rulesRepo.listRules(tx, {
            status: query.status,
            severity: query.severity,
            category: query.category,
            projectIds: projectsVisibleTo(auth.permissions),
            page: query.page,
            pageSize: query.pageSize,
          });
      return {
        data: await this.withConflicts(tx, auth, rows),
        meta: { page: query.page, pageSize: query.pageSize, total },
      };
    });
  }

  async get(auth: UserAuth, ruleId: string): Promise<Rule> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const row = await this.findReadable(tx, auth, ruleId);
      return this.one(tx, auth, row);
    });
  }

  /** Histórico da regra, da versão mais nova para a mais antiga; continua consultável depois de arquivada. */
  async versions(auth: UserAuth, ruleId: string): Promise<RuleVersion[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.findReadable(tx, auth, ruleId);
      return (await rulesRepo.listRuleVersions(tx, ruleId)).map(toRuleVersion);
    });
  }

  async create(auth: UserAuth, input: RuleInput): Promise<Rule> {
    const { rule, job } = await this.db.withTenant(auth.tenantId, async (tx) => {
      const scope = await this.resolveInputScope(tx, auth, input);
      if (!canManageRuleScope(auth.permissions, scope)) throw ApiError.forbidden();
      const row = await rulesRepo.insertRule(tx, {
        id: uuidv7(),
        versionId: uuidv7(),
        tenantId: auth.tenantId,
        scopeType: input.scopeType,
        scopeId: input.scopeId,
        title: input.title,
        description: input.description,
        category: input.category,
        severity: input.severity,
        createdBy: auth.userId,
      });
      await this.event(tx, auth, "rule.version_created", row);
      return { rule: await this.one(tx, auth, row), job: jobFor(row) };
    });
    // Depois do commit: a regra já está salva; falha ao enfileirar só é logada.
    await this.queue.enqueue(job);
    return rule;
  }

  async update(auth: UserAuth, ruleId: string, input: RuleInput): Promise<Rule> {
    const { rule, job } = await this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.findManageable(tx, auth, ruleId);
      if (input.scopeType !== current.scopeType || input.scopeId !== current.scopeId) {
        const message = RULE_MESSAGES.immutableScope;
        const field = input.scopeType !== current.scopeType ? "scopeType" : "scopeId";
        throw ApiError.validation(message, [{ field, message }]);
      }
      if (!canEditRule(current.status)) throw ApiError.conflict(RULE_MESSAGES.notEditable);
      // Salvar sem mudança não gera versão, evento nem checagem.
      const changedFields = ruleContentChanges(current, input);
      if (changedFields.length === 0) return { rule: await this.one(tx, auth, current), job: null };

      const updated = await rulesRepo.addRuleVersion(tx, ruleId, {
        versionId: uuidv7(),
        title: input.title,
        description: input.description,
        category: input.category,
        severity: input.severity,
        createdBy: auth.userId,
      });
      // Deixou de estar ativa entre a leitura e a gravação (arquivada por outra pessoa).
      if (!updated) throw ApiError.conflict(RULE_MESSAGES.notEditable);
      // O achado citava a versão anterior; se o conflito continuar, a checagem grava outro.
      await consistencyFindingsRepo.resolveFindingsForRule(tx, ruleId);
      await this.event(tx, auth, "rule.version_created", updated, { changedFields });
      return { rule: await this.one(tx, auth, updated), job: jobFor(updated) };
    });
    if (job) await this.queue.enqueue(job);
    return rule;
  }

  /** `approve` e `reject` em regra sugerida; `archive` em regra ativa. Nenhuma das três cria versão. */
  async decide(auth: UserAuth, ruleId: string, action: RuleDecisionAction): Promise<Rule> {
    const { rule, job } = await this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.findManageable(tx, auth, ruleId);
      const status = nextStatus(current, action);
      // Aprovar regra de repositório: trava o repositório até o commit. Se um desvínculo chegou antes, a
      // sugerida já foi recusada e a aprovação cai no 409 de "já decidida" logo abaixo.
      if (action === "approve" && current.scopeType === "repository" && current.scopeId) {
        await repositoriesRepo.findRepository(tx, current.scopeId, { lock: "share" });
      }
      const updated = await rulesRepo.setRuleStatus(tx, ruleId, {
        from: ruleDecisionSource(action),
        to: status,
        ...(action === "approve" ? { approvedBy: auth.userId } : {}),
      });
      // Outra decisão chegou antes (duas pessoas na fila de sugeridas).
      if (!updated) throw ApiError.conflict(RULE_MESSAGES.alreadyDecided);
      if (action === "archive") await consistencyFindingsRepo.resolveFindingsForRule(tx, ruleId);
      await this.event(
        tx,
        auth,
        DECISION_EVENTS[action],
        updated,
        action === "archive"
          ? { reason: "manual" }
          : { sourceDocumentVersionId: updated.sourceDocumentVersionId },
      );
      return {
        rule: await this.one(tx, auth, updated),
        // A sugerida só passa a valer agora: é a aprovação que pede a checagem.
        job: action === "approve" ? jobFor(updated) : null,
      };
    });
    if (job) await this.queue.enqueue(job);
    return rule;
  }

  /** Regras efetivas do repositório, com os filtros de severidade e categoria e a paginação em memória. */
  private async effectiveRules(
    tx: Tx,
    auth: UserAuth,
    repositoryId: string,
    query: ListRulesQuery,
  ): Promise<{ rows: RuleView[]; total: number }> {
    const repository = await repositoriesRepo.findRepository(tx, repositoryId);
    if (!repository || !hasAccessToProject(auth.permissions, repository.projectId)) {
      throw ApiError.notFound();
    }
    const effective = (await rulesRepo.listEffectiveRules(tx, repository)).filter(
      (row) =>
        (!query.severity || row.severity === query.severity) &&
        (!query.category || row.category === query.category),
    );
    const start = (query.page - 1) * query.pageSize;
    return { rows: effective.slice(start, start + query.pageSize), total: effective.length };
  }

  /**
   * Escopo informado na criação, com o projeto resolvido. Projeto ou repositório inexistente, de outro
   * tenant (o RLS esconde) ou que o usuário não enxerga → 404. Projeto arquivado é aceito.
   */
  private async resolveInputScope(tx: Tx, auth: UserAuth, input: RuleInput): Promise<RuleScope> {
    if (input.scopeType === "tenant" || input.scopeId === null) {
      return { scopeType: "tenant", scopeId: null, projectId: null };
    }
    let projectId: string;
    if (input.scopeType === "project") {
      if (!hasAccessToProject(auth.permissions, input.scopeId)) throw ApiError.notFound();
      if (!(await projectsRepo.findProject(tx, input.scopeId))) throw ApiError.notFound();
      projectId = input.scopeId;
    } else {
      // Trava o repositório até o commit: um desvínculo concorrente espera a regra existir e a arquiva.
      const repository = await repositoriesRepo.findRepository(tx, input.scopeId, {
        lock: "share",
      });
      if (!repository || !hasAccessToProject(auth.permissions, repository.projectId)) {
        throw ApiError.notFound();
      }
      projectId = repository.projectId;
    }
    return { scopeType: input.scopeType, scopeId: input.scopeId, projectId };
  }

  /** A regra, se existe e o usuário pode lê-la (senão 404, como regra de outro tenant). */
  private async findReadable(tx: Tx, auth: UserAuth, ruleId: string): Promise<RuleView> {
    const row = await rulesRepo.findRule(tx, ruleId);
    if (!row || !canReadRuleScope(auth.permissions, row)) throw ApiError.notFound();
    return row;
  }

  /** A regra, se o usuário pode geri-la no escopo em que foi gravada (403 se só pode ler). */
  private async findManageable(tx: Tx, auth: UserAuth, ruleId: string): Promise<RuleView> {
    const row = await this.findReadable(tx, auth, ruleId);
    if (!canManageRuleScope(auth.permissions, row)) throw ApiError.forbidden();
    return row;
  }

  private async one(tx: Tx, auth: UserAuth, row: RuleView): Promise<Rule> {
    const [rule] = await this.withConflicts(tx, auth, [row]);
    return rule!;
  }

  /** Junta a cada regra os achados de consistência abertos cuja outra regra o usuário pode ler. */
  private async withConflicts(tx: Tx, auth: UserAuth, rows: RuleView[]): Promise<Rule[]> {
    const findings = await consistencyFindingsRepo.listOpenFindingsForRules(
      tx,
      rows.map((row) => row.id),
    );
    const byRule = new Map<string, OpenRuleFinding[]>();
    for (const finding of findings) {
      const readable = canReadRuleScope(auth.permissions, {
        scopeType: finding.otherScopeType,
        scopeId: finding.otherScopeId,
        projectId: finding.otherProjectId,
      });
      if (!readable) continue;
      byRule.set(finding.ruleId, [...(byRule.get(finding.ruleId) ?? []), finding]);
    }
    return rows.map((row) => toRule(row, byRule.get(row.id) ?? []));
  }

  private async event(
    tx: Tx,
    auth: UserAuth,
    eventType: RuleEventType,
    row: RuleView,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await appendEvent(tx, {
      tenantId: auth.tenantId,
      eventType,
      actorType: "user",
      actorId: auth.userId,
      projectId: row.projectId,
      ruleVersionIds: [row.currentVersionId],
      payload: ruleEventPayload(row, extra),
    });
  }
}

const jobFor = (row: RuleView): RuleConsistencyJobData => ({
  tenantId: row.tenantId,
  ruleId: row.id,
  version: row.currentVersion,
});

/** Novo status pelo ciclo do domínio; transição inválida vira o 409 do contrato, com o texto da tela. */
function nextStatus(row: RuleView, action: RuleDecisionAction) {
  try {
    return decideRule(row.status, action);
  } catch (error) {
    if (error instanceof DomainError) throw ApiError.conflict(RULE_MESSAGES.cannotDecide[action]);
    throw error;
  }
}
