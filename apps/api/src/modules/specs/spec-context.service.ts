// Contexto da tarefa para a IA do dev (RF-017; feature 011): `GET /issues/{issueKey}/context`.
// A tarefa é relida no issue tracker pelo worker (ADR-0014): a API enfileira, espera e monta o resto com o que
// está no banco. Todo texto do tenant sai com os segredos redigidos, e o que vem do tracker é dado não
// confiável (o MCP server o entrega ao modelo num bloco delimitado).
import { Inject, Injectable } from "@nestjs/common";
import {
  ISSUE_INTAKE_MESSAGES,
  SPEC_MESSAGES,
  type IssueContext,
  type IssueContextQuery,
  type PendingFeedback,
} from "@issue-pilot/contracts";
import {
  companyProfilesRepo,
  feedbacksRepo,
  issueTemplatesRepo,
  overridesRepo,
  projectProfilesRepo,
  repositoriesRepo,
  repositoryProfilesRepo,
  rulesRepo,
  specsRepo,
  type DbClient,
  type IssueRow,
  type RepositoryRow,
  type Tx,
} from "@issue-pilot/db";
import {
  hasAccessToProject,
  pendingDelta,
  redactSecrets,
  resolveEffectiveTemplates,
  resolveRepositoryProfile,
} from "@issue-pilot/domain";
import { markdownSections } from "@issue-pilot/integrations";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { companyProfileOf } from "../company-profile/company-profile.service.js";
import { ConfigHealthService } from "../config-health/config-health.service.js";
import { pendingFeedbackApplications } from "../feedback/presenter.js";
import { toTemplate } from "../issue-templates/issue-templates.service.js";
import { toRepository } from "../projects/mappers.js";
import { projectProfileOf } from "../projects/project-profile.service.js";
import { toRule } from "../rules/mappers.js";
import { findExecutableIssue, presentIssue } from "../workflow/issue-access.js";
import { toPlanTask, toSpec } from "./mappers.js";

/** Troca os segredos de todo texto dentro do valor (objetos e listas), sem mexer no resto. */
function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactSecrets(value).text as T;
  if (Array.isArray(value)) return value.map((item: unknown) => redactDeep(item)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item as unknown)]),
    ) as T;
  }
  return value;
}

/**
 * O repositório local do dev, que precisa ser do projeto da tarefa. Inexistente ou de projeto que o usuário
 * não enxerga → 404; de outro projeto → 409 com o texto da spec 011.
 */
export async function findIssueRepository(
  tx: Tx,
  auth: UserAuth,
  issue: { projectId: string; externalKey: string },
  repositoryId: string,
  /** `share` na transação que grava: o desvínculo (que trava a linha em `update`) espera o commit. */
  options: { lock?: "share" } = {},
): Promise<RepositoryRow> {
  const repository = await repositoriesRepo.findRepository(tx, repositoryId, options);
  if (!repository || !hasAccessToProject(auth.permissions, repository.projectId)) {
    throw ApiError.notFound();
  }
  if (repository.projectId !== issue.projectId) {
    throw ApiError.conflict(SPEC_MESSAGES.repositoryOfAnotherProject(issue.externalKey));
  }
  return repository;
}

@Injectable()
export class SpecContextService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
    private readonly health: ConfigHealthService,
  ) {}

  /** GET /issues/{issueKey}/context (getIssueContext; MCP `get_issue_context`). */
  async context(auth: UserAuth, issueKey: string, query: IssueContextQuery): Promise<IssueContext> {
    const { issue, repository } = await this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await findExecutableIssue(tx, auth, issueKey);
      return {
        issue: found,
        repository: await findIssueRepository(tx, auth, found, query.repositoryId),
      };
    });
    // Pendência bloqueante na configuração: o `spec` não roda (422 `CONFIG_INCOMPLETE`, feature 008).
    await this.health.assertNoBlocking(auth.tenantId, repository.id, {
      pluginVersion: query.pluginVersion,
    });

    const read = await this.queue.runIssueContext({ tenantId: auth.tenantId, issueId: issue.id });
    if (read.status === "not_found") throw ApiError.notFound(ISSUE_INTAKE_MESSAGES.notFound);
    if (read.status !== "ok") throw ApiError.serviceUnavailable(SPEC_MESSAGES.trackerUnavailable);

    return this.db.withTenant(auth.tenantId, async (tx) => {
      const templates = await issueTemplatesRepo.listTemplates(tx, { projectId: issue.projectId });
      const template =
        resolveEffectiveTemplates(
          templates.filter((row) => row.projectId === null),
          templates.filter((row) => row.projectId !== null),
        ).find((row) => row.issueType === issue.issueType) ?? null;
      const projectProfileRow = await projectProfilesRepo.findProjectProfile(tx, issue.projectId);
      // A parte técnica é a efetiva do repositório (o perfil próprio substitui a do projeto por inteiro); as
      // convenções de branch, commit e PR são sempre as do projeto.
      const { source: _source, ...technical } = resolveRepositoryProfile(
        projectProfileRow,
        await repositoryProfilesRepo.findRepositoryProfile(tx, repository.id),
      );
      const spec = await specsRepo.findSpecByIssue(tx, issue.id);
      const currentSpec = spec ? toSpec(issue.externalKey, spec) : null;
      const context: Omit<IssueContext, "untrustedContent"> = {
        issue: await presentIssue(tx, issue),
        template: template ? toTemplate(template) : null,
        rules: (await rulesRepo.listEffectiveRules(tx, repository)).map((rule) => toRule(rule)),
        companyProfile: companyProfileOf(await companyProfilesRepo.findCompanyProfile(tx)),
        projectProfile: { ...projectProfileOf(projectProfileRow), ...technical },
        repository: toRepository(repository),
        currentSpec,
        // O que a próxima execução tem a fazer: as pendentes e as invalidadas por reverter (spec 013, P1).
        pendingDelta: pendingDelta(spec?.tasks ?? []).map(toPlanTask),
        // Feedbacks liberados e ainda sem versão (feature 012, ADR-0015): o `spec-writer` os aplica.
        pendingFeedback: await pendingFeedbackOf(tx, issue),
      };
      return {
        ...redactDeep(context),
        // Já redigido pelo worker. Os campos são as seções da descrição pelos rótulos do template efetivo.
        untrustedContent: {
          description: read.description,
          fields: markdownSections(
            read.description,
            (template?.fields ?? []).map((field) => field.label),
          ),
          comments: read.comments,
        },
      };
    });
  }
}

/** `IssueContext.pendingFeedback`: do mais antigo para o mais novo, com as regras liberadas por override. */
async function pendingFeedbackOf(tx: Tx, issue: IssueRow): Promise<PendingFeedback[]> {
  const pending = await pendingFeedbackApplications(tx, issue);
  if (pending.length === 0) return [];
  const overrides = (
    await overridesRepo.listByFeedbackIds(
      tx,
      pending.map((item) => item.feedback.id),
    )
  ).filter((row) => row.status === "approved" && row.ruleVersionId);
  const targets = await feedbacksRepo.findConflictTargets(tx, {
    ruleVersionIds: overrides.map((row) => row.ruleVersionId!),
    documentVersionIds: [],
  });
  return pending.map(({ feedback, release }) => ({
    id: feedback.id,
    // `pending` só é verdadeiro em feedback do dev (plano ou implementação).
    checkpoint: feedback.checkpoint,
    source: feedback.source,
    reviewerLogin: feedback.reviewerLogin,
    body: feedback.body,
    origin: release!,
    warningJustification: feedback.warningJustification,
    overriddenRules: overrides
      .filter((row) => row.feedbackId === feedback.id)
      .flatMap((row) => {
        const rule = targets.rules.get(row.ruleVersionId!);
        return rule
          ? [{ ruleVersionId: row.ruleVersionId!, ruleTitle: rule.title, ruleVersion: rule.version }]
          : [];
      }),
    createdAt: feedback.createdAt.toISOString(),
  }));
}
