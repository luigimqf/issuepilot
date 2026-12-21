import { z } from "zod";
import { pageMetaSchema, pageQuerySchema } from "./common.js";
import { feedbackSchema, overrideSchema, scopeChangeSchema } from "./feedback.js";
import { gateRunSchema } from "./gates.js";
import { issueStateSchema } from "./integrations.js";
import { ruleSeveritySchema } from "./rules.js";

// Auditoria (feature 015, RF-025), espelhando contracts/openapi.yaml. O catálogo dos tipos de evento existe
// também em `packages/domain` (`DOMAIN_EVENT_TYPES`); um teste da API confere que as duas listas são iguais.
// Os rótulos e os textos são os das tabelas "Textos da interface" da spec 015 (um teste confere): texto novo
// ou alterado entra primeiro na spec.

export const AUDIT_EVENT_TYPES = [
  "tenant.created",
  "tenant.status_changed",
  "tenant.settings_updated",
  "invitation.created",
  "invitation.revoked",
  "invitation.accepted",
  "role.assigned",
  "role.unassigned",
  "user.deactivated",
  "user.reactivated",
  "user.issue_tracker_account_linked",
  "user.issue_tracker_account_unlinked",
  "user.issue_tracker_account_updated",
  "cli_token.issued",
  "cli_token.revoked",
  "integration.connected",
  "integration.disconnected",
  "integration.status_changed",
  "status_mapping.updated",
  "project.created",
  "project.updated",
  "project.archived",
  "project.unarchived",
  "repository.linked",
  "repository.unlinked",
  "repository.claude_md_checked",
  "company_profile.updated",
  "project_profile.updated",
  "repository_profile.updated",
  "repository_profile.removed",
  "issue_template.created",
  "issue_template.updated",
  "issue_template.deleted",
  "rule.version_created",
  "rule.approved",
  "rule.rejected",
  "rule.archived",
  "knowledge.document_uploaded",
  "knowledge.document_indexed",
  "knowledge.document_ingestion_failed",
  "knowledge.document_archived",
  "issue.imported",
  "issue.intake_skipped",
  "issue.dor_validated",
  "issue.opt_in_label_removed",
  "issue.transitioned",
  "issue.external_synced",
  "issue.external_sync_failed",
  "issue.external_change_detected",
  "issue.comment_requested",
  "issue.comment_posted",
  "issue.comment_failed",
  "spec.version_created",
  "checkpoint.approved",
  "feedback.submitted",
  "override.requested",
  "override.decided",
  "scope_change.decided",
  "plan_task.completed",
  "plan_task.reverted",
  "gate.recorded",
  "pull_request.opened",
  "pull_request.reused",
  "pull_request.ready_for_review",
  "pull_request.review_submitted",
  "pull_request.merged",
  "pull_request.closed",
  "pull_request.reopened",
] as const;
export const auditEventTypeSchema = z.enum(AUDIT_EVENT_TYPES);
export type AuditEventType = z.infer<typeof auditEventTypeSchema>;

export const AUDIT_EVENT_LABELS: Record<AuditEventType, string> = {
  "tenant.created": "Empresa criada",
  "tenant.status_changed": "Situação da empresa alterada",
  "tenant.settings_updated": "Configurações da pipeline alteradas",
  "invitation.created": "Convite enviado",
  "invitation.revoked": "Convite revogado",
  "invitation.accepted": "Convite aceito",
  "role.assigned": "Papel atribuído",
  "role.unassigned": "Papel removido",
  "user.deactivated": "Usuário desativado",
  "user.reactivated": "Usuário reativado",
  "user.issue_tracker_account_linked": "Conta do Jira vinculada",
  "user.issue_tracker_account_unlinked": "Conta do Jira desvinculada",
  "user.issue_tracker_account_updated": "Conta do Jira informada",
  "cli_token.issued": "Dispositivo conectado",
  "cli_token.revoked": "Dispositivo revogado",
  "integration.connected": "Integração conectada",
  "integration.disconnected": "Integração desconectada",
  "integration.status_changed": "Situação da integração alterada",
  "status_mapping.updated": "Mapeamento de status alterado",
  "project.created": "Projeto criado",
  "project.updated": "Projeto alterado",
  "project.archived": "Projeto arquivado",
  "project.unarchived": "Projeto reativado",
  "repository.linked": "Repositório vinculado",
  "repository.unlinked": "Repositório desvinculado",
  "repository.claude_md_checked": "CLAUDE.md verificado",
  "company_profile.updated": "Perfil da empresa alterado",
  "project_profile.updated": "Perfil do projeto alterado",
  "repository_profile.updated": "Perfil do repositório alterado",
  "repository_profile.removed": "Perfil do repositório removido",
  "issue_template.created": "Template de tarefa criado",
  "issue_template.updated": "Template de tarefa alterado",
  "issue_template.deleted": "Template de tarefa excluído",
  "rule.version_created": "Regra alterada",
  "rule.approved": "Regra aprovada",
  "rule.rejected": "Regra sugerida recusada",
  "rule.archived": "Regra arquivada",
  "knowledge.document_uploaded": "Documento enviado",
  "knowledge.document_indexed": "Documento indexado",
  "knowledge.document_ingestion_failed": "Indexação do documento falhou",
  "knowledge.document_archived": "Documento arquivado",
  "issue.imported": "Tarefa importada",
  "issue.intake_skipped": "Tarefa não importada",
  "issue.dor_validated": "Definition of Ready validada",
  "issue.opt_in_label_removed": "Label issue-pilot removida",
  "issue.transitioned": "Estado alterado",
  "issue.external_synced": "Status sincronizado com o Jira",
  "issue.external_sync_failed": "Sincronização com o Jira falhou",
  "issue.external_change_detected": "Alteração detectada no Jira",
  "issue.comment_requested": "Comentário pedido",
  "issue.comment_posted": "Comentário publicado",
  "issue.comment_failed": "Comentário não publicado",
  "spec.version_created": "Spec gerada",
  "checkpoint.approved": "Checkpoint aprovado",
  "feedback.submitted": "Feedback enviado",
  "override.requested": "Override pedido",
  "override.decided": "Override decidido",
  "scope_change.decided": "Mudança de escopo decidida",
  "plan_task.completed": "Tarefa do plano concluída",
  "plan_task.reverted": "Tarefa do plano revertida",
  "gate.recorded": "Gate registrado",
  "pull_request.opened": "PR aberto",
  "pull_request.reused": "PR reaproveitado",
  "pull_request.ready_for_review": "PR pronto para revisão",
  "pull_request.review_submitted": "Revisão do PR recebida",
  "pull_request.merged": "PR mergeado",
  "pull_request.closed": "PR fechado sem merge",
  "pull_request.reopened": "PR reaberto",
};

/** Rótulo do tipo; tipo fora do catálogo (histórico) aparece com o próprio código. */
export const auditEventLabel = (eventType: string): string =>
  (AUDIT_EVENT_LABELS as Record<string, string | undefined>)[eventType] ?? eventType;

export const AUDIT_MESSAGES = {
  title: "Auditoria",
  filters: {
    issue: "Tarefa",
    project: "Projeto",
    actor: "Pessoa ou agente",
    eventType: "Tipo de evento",
    period: "Período",
  },
  columns: {
    occurredAt: "Data e hora",
    actor: "Ator",
    event: "Evento",
    issue: "Tarefa",
    specVersion: "Versão da spec",
    rule: "Regra citada",
  },
  empty: "Nenhum evento encontrado para os filtros escolhidos.",
  noValue: "—",
  loadFailed: "Não foi possível carregar a auditoria. Tente de novo.",
  actors: {
    agent: "Agente: {nome} (executado por {pessoa})",
    system: "Sistema",
    github: "GitHub",
    jira: "Jira",
    reviewer: "Revisor {login} (GitHub)",
  },
  /** Erros da API (não aparecem na tela, que só monta filtros válidos). */
  invalidPeriod: "O início do período precisa ser anterior ao fim.",
  eventNotFound: "Evento não encontrado.",
  projectNotFound: "Projeto não encontrado.",
} as const;

export const AUDIT_ORDERS = ["asc", "desc"] as const;
export type AuditOrder = (typeof AUDIT_ORDERS)[number];

/** Query de GET /audit-events. Sem `order`: `asc` com `issueKey`, `desc` nos outros casos (decide o service). */
export const auditEventListQuerySchema = pageQuerySchema
  .extend({
    issueKey: z.string().min(1).max(100).optional(),
    projectId: z.uuid().optional(),
    actorId: z.string().min(1).max(100).optional(),
    eventType: auditEventTypeSchema.optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    order: z.enum(AUDIT_ORDERS).optional(),
  })
  .refine((value) => !value.from || !value.to || new Date(value.from) < new Date(value.to), {
    path: ["to"],
    message: AUDIT_MESSAGES.invalidPeriod,
  });
export type AuditEventListQuery = z.infer<typeof auditEventListQuerySchema>;

/** `eventId` do caminho: o `bigint` do evento, em texto. */
export const auditEventIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/);

export const auditPersonSchema = z.object({ id: z.uuid(), name: z.string() });
export type AuditPerson = z.infer<typeof auditPersonSchema>;

/** Pessoa do filtro "Pessoa ou agente"; a desativada continua na lista (tem eventos na trilha). */
export const auditActorSchema = z.object({ id: z.uuid(), name: z.string(), active: z.boolean() });
export type AuditActor = z.infer<typeof auditActorSchema>;

/** GET /audit-events/actors: as pessoas do filtro "Pessoa ou agente". */
export const auditActorListSchema = z.object({ data: z.array(auditActorSchema) });
export type AuditActorList = z.infer<typeof auditActorListSchema>;

export const auditCitedRuleSchema = z.object({
  ruleId: z.uuid(),
  ruleVersionId: z.uuid(),
  title: z.string(),
  version: z.int(),
});
export type AuditCitedRule = z.infer<typeof auditCitedRuleSchema>;

const domainEventShape = {
  id: z.string(),
  /** Um dos valores do catálogo; o histórico pode trazer um tipo fora dele. */
  eventType: z.string(),
  actorType: z.enum(["user", "agent", "system", "webhook"]),
  actorId: z.string().nullable(),
  /** Nome atual do usuário; nulo para agente, sistema e webhook. */
  actorName: z.string().nullable(),
  /** Ator `agent`: quem executou o comando. */
  onBehalfOf: auditPersonSchema.nullable(),
  projectId: z.uuid().nullable(),
  issueKey: z.string().nullable(),
  fromState: issueStateSchema.nullable(),
  toState: issueStateSchema.nullable(),
  specVersion: z.int().nullable(),
  ruleVersionIds: z.array(z.uuid()),
  citedRules: z.array(auditCitedRuleSchema),
  payload: z.record(z.string(), z.unknown()),
  occurredAt: z.iso.datetime(),
};

export const domainEventSchema = z.object(domainEventShape);
export type DomainEvent = z.infer<typeof domainEventSchema>;

export const auditEventListSchema = z.object({
  data: z.array(domainEventSchema),
  meta: pageMetaSchema,
});
export type AuditEventList = z.infer<typeof auditEventListSchema>;

export const auditRuleSchema = z.object({
  ruleId: z.uuid(),
  ruleVersionId: z.uuid(),
  title: z.string(),
  version: z.int(),
  severity: ruleSeveritySchema,
  description: z.string(),
});
export type AuditRule = z.infer<typeof auditRuleSchema>;

// Feedback, override e mudança de escopo como a auditoria os devolve: as pessoas só com id e nome (ADR-0019).
export const auditOverrideSchema = overrideSchema.extend({
  requestedBy: auditPersonSchema,
  decidedBy: auditPersonSchema.nullable(),
});
export type AuditOverride = z.infer<typeof auditOverrideSchema>;

export const auditScopeChangeSchema = scopeChangeSchema.extend({
  decidedBy: auditPersonSchema.nullable(),
});
export type AuditScopeChange = z.infer<typeof auditScopeChangeSchema>;

export const auditFeedbackSchema = feedbackSchema.extend({
  author: auditPersonSchema.nullable(),
  scopeChange: auditScopeChangeSchema.nullable(),
  overrides: z.array(auditOverrideSchema),
});
export type AuditFeedback = z.infer<typeof auditFeedbackSchema>;

/** Chaves do payload que guardam o id de um usuário; o detalhe traz o nome em `people`. */
export const AUDIT_PAYLOAD_PERSON_KEYS = ["userId", "requestedBy", "decidedBy", "approverId"] as const;

/** Evento com o que ele cita resolvido (ADR-0019). Os blocos vêm conforme o tipo do evento. */
export const auditEventDetailSchema = z.object({
  ...domainEventShape,
  issue: z.object({ key: z.string(), externalUrl: z.url() }).nullable(),
  rules: z.array(auditRuleSchema),
  /** Usuários citados no payload (`AUDIT_PAYLOAD_PERSON_KEYS`), com o nome atual. */
  people: z.array(auditPersonSchema),
  feedback: auditFeedbackSchema.nullable(),
  override: auditOverrideSchema.nullable(),
  scopeChange: auditScopeChangeSchema.nullable(),
  gateRun: gateRunSchema.nullable(),
});
export type AuditEventDetail = z.infer<typeof auditEventDetailSchema>;

/** O que a tela precisa de um evento para dizer quem foi o ator. */
export type AuditActorSource = Pick<
  DomainEvent,
  "actorType" | "actorId" | "actorName" | "onBehalfOf" | "payload"
>;

/**
 * Texto do ator (tabela da spec 015). O revisor de fora do tenant (feature 014) é reconhecido pelo
 * `reviewerLogin` do payload; usuário sem nome (linha que não existe mais) aparece com o id.
 */
export function auditActorLabel(event: AuditActorSource): string {
  const A = AUDIT_MESSAGES.actors;
  if (event.actorType === "user")
    return event.actorName ?? event.actorId ?? AUDIT_MESSAGES.noValue;
  if (event.actorType === "agent")
    return A.agent
      .replace("{nome}", event.actorId ?? AUDIT_MESSAGES.noValue)
      .replace("{pessoa}", event.onBehalfOf?.name ?? AUDIT_MESSAGES.noValue);
  if (event.actorType === "webhook") {
    const login = event.payload.reviewerLogin;
    if (typeof login === "string" && login !== "") return A.reviewer.replace("{login}", login);
    if (event.actorId === "github") return A.github;
    if (event.actorId === "jira") return A.jira;
  }
  return A.system;
}
