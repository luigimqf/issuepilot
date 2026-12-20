// Spec, plano e checkpoint 1 (feature 011). Espelha contracts/openapi.yaml (schemas Spec, SpecVersion,
// SpecVersionInput, PlanTask, RuleConflictCheck e os corpos de /rule-conflict-checks e /approvals).
import { z } from "zod";
import { ruleSeveritySchema } from "./rules.js";

export const ACCEPTANCE_CRITERION_CODE_PATTERN = "^AC-[1-9][0-9]*$";
export const PLAN_TASK_CODE_PATTERN = "^T-[1-9][0-9]*$";
const acCode = z.string().regex(new RegExp(ACCEPTANCE_CRITERION_CODE_PATTERN));
const taskCode = z.string().regex(new RegExp(PLAN_TASK_CODE_PATTERN));

/** Checkpoints da pipeline: plano (CP1), implementação (CP2) e pull request (CP3). */
export const CHECKPOINTS = ["plan", "implementation", "pull_request"] as const;

export const PLAN_TASK_STATUSES = ["pending", "done", "invalidated"] as const;
export const planTaskStatusSchema = z.enum(PLAN_TASK_STATUSES);
export type PlanTaskStatus = z.infer<typeof planTaskStatusSchema>;

export const SPEC_LIMITS = {
  /** O `spec.md`: mesmo limite do texto de `POST /rule-conflict-checks`. */
  contentMd: 100_000,
  conflictText: 100_000,
  criterionText: 2000,
  criteria: 100,
  taskDescription: 2000,
  taskExpectedTests: 2000,
  planTasks: 200,
  sources: 200,
  commitSha: 64,
} as const;

/** Seções obrigatórias do `spec.md` (RF-017), detectadas pelo título. */
export const SPEC_SECTION_TITLES = [
  "Contexto",
  "Regras aplicáveis",
  "Design técnico",
  "Plano",
  "Histórico",
] as const;

export const acceptanceCriterionSchema = z.object({ code: acCode, text: z.string() });
export type AcceptanceCriterion = z.infer<typeof acceptanceCriterionSchema>;

export const specSourcesSchema = z.object({
  ruleVersionIds: z.array(z.uuid()),
  documentVersionIds: z.array(z.uuid()),
  claudeMdCommitSha: z.string(),
});
export type SpecSources = z.infer<typeof specSourcesSchema>;

export const planTaskSchema = z.object({
  code: taskCode,
  description: z.string(),
  coversAcceptanceCriteria: z.array(z.string()),
  expectedTests: z.string().nullable().optional(),
  status: planTaskStatusSchema,
  introducedInVersion: z.int(),
  invalidatedInVersion: z.int().nullable().optional(),
  completedAt: z.iso.datetime().nullable().optional(),
  completedCommitSha: z.string().nullable().optional(),
  /** Reversão de uma tarefa invalidada que já tinha sido concluída (feature 013). */
  revertedAt: z.iso.datetime().nullable().optional(),
  revertedCommitSha: z.string().nullable().optional(),
});
export type PlanTask = z.infer<typeof planTaskSchema>;

export const specVersionSchema = z.object({
  version: z.int(),
  repositoryId: z.uuid(),
  contentMd: z.string(),
  planJson: z.record(z.string(), z.unknown()),
  contentSha256: z.string(),
  acceptanceCriteria: z.array(acceptanceCriterionSchema),
  sources: specSourcesSchema,
  createdFromFeedbackId: z.uuid().nullable().optional(),
  createdBy: z.uuid().optional(),
  createdAt: z.iso.datetime(),
});
export type SpecVersion = z.infer<typeof specVersionSchema>;

export const specSchema = z.object({
  issueKey: z.string(),
  currentVersion: z.int(),
  approvedVersion: z.int().nullable().optional(),
  current: specVersionSchema,
  planTasks: z.array(planTaskSchema),
});
export type Spec = z.infer<typeof specSchema>;

export const PLAN_TASK_ACTIONS = ["add", "invalidate", "keep"] as const;

export const specVersionInputSchema = z.object({
  repositoryId: z.uuid(),
  baseVersion: z.int().min(0),
  contentMd: z.string().min(1).max(SPEC_LIMITS.contentMd),
  planJson: z.record(z.string(), z.unknown()),
  acceptanceCriteria: z
    .array(z.object({ code: acCode, text: z.string().min(1).max(SPEC_LIMITS.criterionText) }))
    .min(1)
    .max(SPEC_LIMITS.criteria),
  sources: z.object({
    ruleVersionIds: z.array(z.uuid()).max(SPEC_LIMITS.sources),
    documentVersionIds: z.array(z.uuid()).max(SPEC_LIMITS.sources),
    claudeMdCommitSha: z.string().min(1).max(SPEC_LIMITS.commitSha),
  }),
  planTasks: z
    .array(
      z.object({
        code: taskCode,
        action: z.enum(PLAN_TASK_ACTIONS),
        description: z.string().min(1).max(SPEC_LIMITS.taskDescription).optional(),
        coversAcceptanceCriteria: z.array(acCode).max(SPEC_LIMITS.criteria).optional(),
        expectedTests: z.string().max(SPEC_LIMITS.taskExpectedTests).optional(),
      }),
    )
    .max(SPEC_LIMITS.planTasks),
  feedbackId: z.uuid().nullable().optional(),
});
export type SpecVersionInput = z.infer<typeof specVersionInputSchema>;

// ── Validação de conflito (POST /rule-conflict-checks) ──

export const RULE_CONFLICT_SUBJECTS = ["feedback", "spec"] as const;

export const ruleConflictCheckInputSchema = z.object({
  issueKey: z.string(),
  repositoryId: z.uuid(),
  subject: z.enum(RULE_CONFLICT_SUBJECTS),
  text: z.string().min(1).max(SPEC_LIMITS.conflictText),
});
export type RuleConflictCheckInput = z.infer<typeof ruleConflictCheckInputSchema>;

export const RULE_CONFLICT_SOURCES = ["rule", "document"] as const;

/** Documento da base de conhecimento citado num conflito (feature 012). */
export const conflictDocumentSchema = z.object({
  documentId: z.uuid(),
  documentVersionId: z.uuid(),
  title: z.string(),
  version: z.int(),
});
export type ConflictDocument = z.infer<typeof conflictDocumentSchema>;

/**
 * Conflito com uma regra (`source: rule`, `document` nulo) ou com um trecho da base de conhecimento
 * (`source: document`: os campos da regra nulos e `severity: blocker`; só no feedback, feature 012).
 */
export const ruleConflictSchema = z.object({
  source: z.enum(RULE_CONFLICT_SOURCES),
  ruleVersionId: z.uuid().nullable(),
  ruleTitle: z.string().nullable(),
  ruleVersion: z.int().nullable(),
  document: conflictDocumentSchema.nullable(),
  severity: ruleSeveritySchema,
  explanation: z.string(),
});
export type RuleConflict = z.infer<typeof ruleConflictSchema>;

export const RULE_CONFLICT_VERDICTS = ["ok", "conflict", "warning"] as const;

export const ruleConflictCheckSchema = z.object({
  verdict: z.enum(RULE_CONFLICT_VERDICTS),
  conflicts: z.array(ruleConflictSchema),
  scopeChange: z.object({
    detected: z.boolean(),
    affectedAcceptanceCriteria: z.array(z.string()),
    explanation: z.string().nullable(),
  }),
});
export type RuleConflictCheck = z.infer<typeof ruleConflictCheckSchema>;

// ── Checkpoint 1 (POST /issues/{issueKey}/approvals) ──

/** O checkpoint precisa ser o do estado da tarefa (CP1 desde a 011; CP2 e CP3 desde a 014). */
export const approvalInputSchema = z.object({
  checkpoint: z.enum(CHECKPOINTS),
  specVersion: z.int().min(1),
});
export type ApprovalInput = z.infer<typeof approvalInputSchema>;

/** Query de GET /issues/{issueKey}/context. */
export const issueContextQuerySchema = z.object({
  repositoryId: z.uuid(),
  pluginVersion: z.string().min(1).max(32).optional(),
});
export type IssueContextQuery = z.infer<typeof issueContextQuerySchema>;

/** Textos da spec 011 (tabela "Textos da interface"). */
export const SPEC_MESSAGES = {
  specReady: (version: number, key: string) =>
    `Spec v${version} pronta para revisão. Aprove com /issue-pilot:approve --id ${key} ou envie feedback.`,
  wrongState: "A spec só pode ser gerada nos estados ready, spec_review ou escalated.",
  localDiverged: (version: number) =>
    `A spec local é diferente da v${version} registrada. Rode /issue-pilot:feedback para registrar a mudança ou restaure a versão registrada.`,
  planApproved: (version: number, key: string) =>
    `Plano aprovado (spec v${version}). Rode /issue-pilot:dev --id ${key}.`,
  staleOnApprove: (current: number) =>
    `Existe uma versão mais nova da spec (v${current}). Revise-a antes de aprovar.`,
  staleOnSave: (current: number) =>
    `Existe uma versão mais nova da spec (v${current}). Gere a spec de novo a partir dela.`,
  ruleConflictLine: (title: string, version: number, explanation: string) =>
    `A spec fere a regra "${title}" (v${version}): ${explanation}`,
  ruleWarningLine: (title: string, version: number, explanation: string) =>
    `A spec conflita com a regra de aviso "${title}" (v${version}): ${explanation}`,
  ruleConflictClosing: "Corrija a parte em conflito e salve de novo.",
  /** Mensagem do 422 do `save_spec`: uma linha por regra e o fecho. */
  ruleConflict: (
    conflicts: ReadonlyArray<{
      ruleTitle: string | null;
      ruleVersion: number | null;
      explanation: string;
    }>,
  ) =>
    [
      ...conflicts.map((c) =>
        SPEC_MESSAGES.ruleConflictLine(c.ruleTitle ?? "", c.ruleVersion ?? 0, c.explanation),
      ),
      SPEC_MESSAGES.ruleConflictClosing,
    ].join("\n"),
  noConflict: "Nenhum conflito com as regras da empresa.",
  repositoryOfAnotherProject: (key: string) =>
    `O repositório local não pertence ao projeto da tarefa ${key}.`,
  missingSections: (titles: readonly string[]) => `Faltam seções na spec: ${titles.join(", ")}.`,
  uncoveredCriterion: (ac: string) => `O ${ac} não é coberto por nenhuma tarefa do plano.`,
  unknownCriterion: (task: string, ac: string) =>
    `A tarefa ${task} cita um critério que não existe: ${ac}.`,
  taskCodeReused: (task: string) => `O código ${task} já foi usado nesta spec.`,
  duplicateCriterion: (ac: string) => `O critério ${ac} aparece mais de uma vez.`,
  duplicateTask: (task: string) => `A tarefa ${task} aparece mais de uma vez.`,
  addIncomplete: (task: string) =>
    `A tarefa nova ${task} precisa de descrição, de ao menos um critério de aceite e dos testes esperados.`,
  unknownTask: (task: string) => `A tarefa ${task} não existe nesta spec.`,
  alreadyInvalidated: (task: string) => `A tarefa ${task} já foi invalidada.`,
  unknownSources: "As fontes citam uma versão de regra ou de documento que não existe.",
  /** O texto julgado (`specConflictText`) passou de `SPEC_LIMITS.conflictText` (quarta revisão). */
  specTooLong:
    "A spec passou do tamanho máximo de 100 mil caracteres, contando os critérios de aceite e as tarefas novas do plano. Resuma e salve de novo.",
  notGitRepository:
    "Esta pasta não é um repositório Git. Abra o Claude Code na pasta do repositório da tarefa.",
  claudeMdCommitUnknown:
    "Não encontrei o commit do CLAUDE.md deste repositório. Rode /issue-pilot:doc para ver como resolver.",
  localOutsideRepository: (key: string) =>
    `O caminho .issue-pilot/specs/${key}/ passa por um link simbólico para fora do repositório. Remova o link e rode /issue-pilot:approve --id ${key} para restaurar a versão registrada.`,
  trackerUnavailable: "Não foi possível ler a tarefa no Jira agora. Tente de novo em instantes.",
  conflictCheckUnavailable:
    "Não foi possível validar a spec contra as regras agora. Tente de novo em instantes.",
  /** 429 de `POST /rule-conflict-checks` e do `save_spec` (cada validação nova é uma chamada paga à IA). */
  conflictCheckRateLimited:
    "Muitas validações contra as regras em pouco tempo. Tente de novo em instantes.",
  showApproved: (version: number) => `Spec: v${version} (aprovada).`,
  showPending: (version: number) => `Spec: v${version} (aguardando aprovação).`,
  showTask: (task: { code: string; status: string; description: string; acs: readonly string[] }) =>
    `${task.code} [${task.status}] ${task.description} (${task.acs.join(", ")})`,
  localMissing: (key: string) =>
    `Não encontrei a spec local de ${key} em .issue-pilot/specs/${key}/. Rode /issue-pilot:spec --id ${key} ou restaure a versão registrada.`,
  restored: (version: number, key: string) =>
    `Spec v${version} restaurada em .issue-pilot/specs/${key}/.`,
} as const;

/** O que a validação de conflito lê de uma versão de spec (o corpo do `save_spec`). */
export interface SpecConflictTextInput {
  contentMd: string;
  acceptanceCriteria: ReadonlyArray<{ code: string; text: string }>;
  planTasks: ReadonlyArray<{
    code: string;
    action: string;
    description?: string;
    coversAcceptanceCriteria?: readonly string[];
    expectedTests?: string;
  }>;
}

/**
 * Texto que a validação de conflito julga numa versão de spec: o `spec.md` e, depois dele, os critérios de
 * aceite e as tarefas novas do plano como o servidor os grava (o `plan.json` é o que a implementação segue).
 * A API monta este texto no `save_spec`, e o MCP server monta o mesmo na pré-checagem (`check_rule_conflict`),
 * para o veredito guardado no worker servir às duas chamadas. Mudar o formato só custa uma chamada a mais
 * enquanto os dois lados não forem atualizados.
 */
/** O texto julgado passa do limite de `POST /rule-conflict-checks` (o `save_spec` e a pré-checagem recusam). */
export const specConflictTextTooLong = (input: SpecConflictTextInput): boolean =>
  specConflictText(input).length > SPEC_LIMITS.conflictText;

export function specConflictText(input: SpecConflictTextInput): string {
  const added = input.planTasks.filter((task) => task.action === "add");
  return [
    input.contentMd.replace(/\r\n/g, "\n").trimEnd(),
    "",
    "---",
    "Critérios de aceite desta versão:",
    ...input.acceptanceCriteria.map((criterion) => `- ${criterion.code}: ${criterion.text}`),
    ...(added.length > 0
      ? [
          "",
          "Tarefas novas do plano nesta versão:",
          ...added.map((task) => {
            const covers = (task.coversAcceptanceCriteria ?? []).join(", ");
            const tests = task.expectedTests ? ` Testes: ${task.expectedTests}` : "";
            return `- ${task.code} (${covers}): ${task.description ?? ""}${tests}`;
          }),
        ]
      : []),
  ].join("\n");
}
