// Templates de tarefa (RF-008, feature 004): um por tipo e escopo, sendo o escopo o padrão do tenant
// (projectId nulo) ou a sobreposição de um projeto. A versão sobe quando os campos mudam.
// Projeto arquivado é aceito (a tela esconde as ações).
import { Inject, Injectable } from "@nestjs/common";
import {
  ISSUE_TEMPLATE_MESSAGES,
  type IssueTemplate,
  type IssueTemplateInput,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  isForeignKeyViolation,
  isUniqueViolation,
  issueTemplatesRepo,
  projectsRepo,
  type DbClient,
  type IssueTemplateRow,
  type Tx,
} from "@issue-pilot/db";
import {
  can,
  hasAccessToProject,
  ISSUE_TYPE_LABELS,
  issueTemplateEventPayload,
  issueTemplateFieldsChanged,
  resolveEffectiveTemplates,
  validateIssueTemplateFields,
  type IssueTemplateEventType,
  type TemplateFieldProblem,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";

const SCOPE_CONSTRAINT = "issue_templates_scope_type_key";

/** Textos da spec (Textos da interface) para cada problema do domínio. */
const PROBLEM_MESSAGES: Record<TemplateFieldProblem, string> = {
  no_fields: ISSUE_TEMPLATE_MESSAGES.noFields,
  duplicate_key: ISSUE_TEMPLATE_MESSAGES.duplicateKey,
  duplicate_label: ISSUE_TEMPLATE_MESSAGES.duplicateLabel,
};
const PROBLEM_FIELD: Record<TemplateFieldProblem, string> = {
  no_fields: "",
  duplicate_key: ".key",
  duplicate_label: ".label",
};

/** Linha do banco → `IssueTemplate` do contrato; usado também pelo contexto da spec (feature 011). */
export const toTemplate = (row: IssueTemplateRow): IssueTemplate => ({
  id: row.id,
  projectId: row.projectId,
  issueType: row.issueType,
  fields: row.fields,
  version: row.version,
});

@Injectable()
export class IssueTemplatesService {
  constructor(@Inject(DB_CLIENT) private readonly db: DbClient) {}

  /**
   * Sem projeto: o padrão do tenant. Com projeto: o efetivo de cada tipo (a sobreposição ou o padrão), para
   * quem enxerga o projeto (senão 404). Ordem: a dos tipos de tarefa.
   */
  async list(auth: UserAuth, projectId: string | null): Promise<IssueTemplate[]> {
    if (projectId && !hasAccessToProject(auth.permissions, projectId)) throw ApiError.notFound();
    return this.db.withTenant(auth.tenantId, async (tx) => {
      if (projectId) await this.assertProjectExists(tx, projectId);
      const rows = await issueTemplatesRepo.listTemplates(tx, { projectId });
      return resolveEffectiveTemplates(
        rows.filter((row) => row.projectId === null),
        rows.filter((row) => row.projectId !== null),
      ).map(toTemplate);
    });
  }

  async create(auth: UserAuth, input: IssueTemplateInput): Promise<IssueTemplate> {
    this.assertValidFields(input);
    this.assertCanManage(auth, input.projectId);
    try {
      return await this.db.withTenant(auth.tenantId, async (tx) => {
        if (input.projectId) await this.assertProjectExists(tx, input.projectId);
        const row = await issueTemplatesRepo.insertTemplate(tx, {
          id: uuidv7(),
          tenantId: auth.tenantId,
          projectId: input.projectId,
          issueType: input.issueType,
          fields: input.fields,
          createdBy: auth.userId,
        });
        await this.event(tx, auth, "issue_template.created", row);
        return toTemplate(row);
      });
    } catch (error) {
      // O único do banco decide também a corrida entre duas criações simultâneas.
      if (isUniqueViolation(error, SCOPE_CONSTRAINT)) {
        throw ApiError.conflict(
          ISSUE_TEMPLATE_MESSAGES.duplicate(ISSUE_TYPE_LABELS[input.issueType]),
        );
      }
      // O projeto sumiu entre a conferência e a gravação (o autor sempre existe).
      if (isForeignKeyViolation(error)) throw ApiError.notFound();
      throw error;
    }
  }

  async update(
    auth: UserAuth,
    templateId: string,
    input: IssueTemplateInput,
  ): Promise<IssueTemplate> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.findManageable(tx, auth, templateId);
      if (input.issueType !== current.issueType || input.projectId !== current.projectId) {
        const message = ISSUE_TEMPLATE_MESSAGES.immutableScope;
        const field = input.issueType !== current.issueType ? "issueType" : "projectId";
        throw ApiError.validation(message, [{ field, message }]);
      }
      this.assertValidFields(input);
      // Salvar sem alteração não gera versão nem evento.
      if (!issueTemplateFieldsChanged(current.fields, input.fields)) return toTemplate(current);
      const updated = await issueTemplatesRepo.updateTemplateFields(tx, templateId, input.fields);
      if (!updated) throw ApiError.notFound();
      await this.event(tx, auth, "issue_template.updated", updated);
      return toTemplate(updated);
    });
  }

  /** Exclusão física. Remover o padrão do tenant não remove as sobreposições dos projetos. */
  async remove(auth: UserAuth, templateId: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.findManageable(tx, auth, templateId);
      if (!(await issueTemplatesRepo.deleteTemplate(tx, templateId))) throw ApiError.notFound();
      await this.event(tx, auth, "issue_template.deleted", current);
    });
  }

  /** O template, se existe e o usuário pode geri-lo no escopo em que foi gravado. */
  private async findManageable(tx: Tx, auth: UserAuth, templateId: string) {
    const row = await issueTemplatesRepo.findTemplate(tx, templateId);
    if (!row) throw ApiError.notFound();
    this.assertCanManage(auth, row.projectId);
    return row;
  }

  /**
   * `issue_templates.manage` no escopo do template: no tenant inteiro para o padrão do tenant; no tenant
   * inteiro ou no próprio projeto para a sobreposição. Projeto que o usuário nem enxerga → 404.
   */
  private assertCanManage(auth: UserAuth, projectId: string | null): void {
    if (can(auth.permissions, "issue_templates.manage", projectId)) return;
    if (projectId && !hasAccessToProject(auth.permissions, projectId)) throw ApiError.notFound();
    throw ApiError.forbidden();
  }

  private async assertProjectExists(tx: Tx, projectId: string): Promise<void> {
    if (!(await projectsRepo.findProject(tx, projectId))) throw ApiError.notFound();
  }

  /** A borda já validou com as mensagens da spec; o domínio repete as regras antes de gravar. */
  private assertValidFields(input: IssueTemplateInput): void {
    const [issue] = validateIssueTemplateFields(input.fields);
    if (!issue) return;
    const message = PROBLEM_MESSAGES[issue.problem];
    const field =
      issue.index === null ? "fields" : `fields.${issue.index}${PROBLEM_FIELD[issue.problem]}`;
    throw ApiError.validation(message, [{ field, message }]);
  }

  private async event(
    tx: Tx,
    auth: UserAuth,
    eventType: IssueTemplateEventType,
    row: IssueTemplateRow,
  ): Promise<void> {
    await appendEvent(tx, {
      tenantId: auth.tenantId,
      eventType,
      actorType: "user",
      actorId: auth.userId,
      projectId: row.projectId,
      payload: issueTemplateEventPayload(row),
    });
  }
}
