import { z } from "zod";
import { pageMetaSchema, pageQuerySchema } from "./common.js";

// Schemas das regras (feature 005) espelhando contracts/openapi.yaml.
// Mensagens são os textos da spec (specs/features/005-regras/spec.md).

export const SCOPE_TYPES = ["tenant", "project", "repository"] as const;
export const scopeTypeSchema = z.enum(SCOPE_TYPES);
export type ScopeType = z.infer<typeof scopeTypeSchema>;

export const RULE_STATUSES = ["suggested", "active", "rejected", "archived"] as const;
export const ruleStatusSchema = z.enum(RULE_STATUSES);
export type RuleStatus = z.infer<typeof ruleStatusSchema>;

export const RULE_SEVERITIES = ["blocker", "warning", "info"] as const;
export const ruleSeveritySchema = z.enum(RULE_SEVERITIES);
export type RuleSeverity = z.infer<typeof ruleSeveritySchema>;

export const RULE_CATEGORIES = ["compliance", "security", "architecture", "code", "business"] as const;
export const ruleCategorySchema = z.enum(RULE_CATEGORIES);
export type RuleCategory = z.infer<typeof ruleCategorySchema>;

/** Rótulos de severidade da spec. */
export const RULE_SEVERITY_LABELS: Readonly<Record<RuleSeverity, string>> = {
  blocker: "Bloqueante",
  warning: "Aviso",
  info: "Informativa",
};

/** Rótulos de categoria da spec. */
export const RULE_CATEGORY_LABELS: Readonly<Record<RuleCategory, string>> = {
  compliance: "Compliance",
  security: "Segurança",
  architecture: "Arquitetura",
  code: "Código",
  business: "Negócio",
};

export const RULE_MESSAGES = {
  created: "Regra criada.",
  noTitle: "Informe o título da regra.",
  noProject: "Escolha o projeto em que a regra vale.",
  severityHelp: "Bloqueante impede spec, feedback e merge. Aviso exige justificativa. Informativa só orienta.",
  suggestedTab: (count: number) => `Sugeridas pela IA (${count})`,
  conflictWarning: (title: string, version: number) =>
    `Possível conflito com a regra ${title} (v${version}).`,
  /** Fora da tabela de textos da spec: confirmados na aprovação do mockup. */
  noRepository: "Escolha o repositório em que a regra vale.",
  titleTooShort: "O título precisa ter ao menos 3 caracteres.",
  noDescription: "Descreva a regra.",
  immutableScope: "O escopo de uma regra não pode ser alterado.",
} as const;

export const RULE_LIMITS = { titleMin: 3, title: 200, description: 10000 } as const;

export const ruleConsistencyWarningSchema = z.object({
  findingId: z.uuid(),
  ruleId: z.uuid(),
  ruleTitle: z.string(),
  ruleVersion: z.int(),
  explanation: z.string(),
  createdAt: z.iso.datetime(),
});
export type RuleConsistencyWarning = z.infer<typeof ruleConsistencyWarningSchema>;

export const ruleSchema = z.object({
  id: z.uuid(),
  status: ruleStatusSchema,
  scopeType: scopeTypeSchema,
  scopeId: z.uuid().nullable().optional(),
  scopeName: z.string().nullable().optional(),
  currentVersion: z.int(),
  currentVersionId: z.uuid(),
  title: z.string(),
  description: z.string(),
  category: ruleCategorySchema,
  severity: ruleSeveritySchema,
  sourceDocumentVersionId: z.uuid().nullable().optional(),
  approvedBy: z.uuid().nullable().optional(),
  approvedByName: z.string().nullable().optional(),
  approvedAt: z.iso.datetime().nullable().optional(),
  conflicts: z.array(ruleConsistencyWarningSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Rule = z.infer<typeof ruleSchema>;

export const ruleVersionSchema = z.object({
  id: z.uuid(),
  ruleId: z.uuid(),
  version: z.int(),
  title: z.string(),
  description: z.string(),
  category: ruleCategorySchema,
  severity: ruleSeveritySchema,
  createdBy: z.uuid().nullable().optional(),
  createdByName: z.string().nullable().optional(),
  createdAt: z.iso.datetime(),
});
export type RuleVersion = z.infer<typeof ruleVersionSchema>;

export const ruleListSchema = z.object({
  data: z.array(ruleSchema).optional(),
  meta: pageMetaSchema.optional(),
});

export const ruleVersionListSchema = z.object({ data: z.array(ruleVersionSchema).optional() });

/**
 * Corpo de POST e PATCH /rules, com as mensagens da spec. Título e descrição são aparados; `scopeId` é
 * obrigatório nos escopos `project` e `repository` e nulo no `tenant`.
 */
export const ruleInputSchema = z
  .object({
    title: z
      .string(RULE_MESSAGES.noTitle)
      .trim()
      // Vazio (depois de aparar) leva o texto da spec; curto demais, o texto próprio.
      .min(RULE_LIMITS.titleMin, {
        error: (issue) =>
          issue.input === "" ? RULE_MESSAGES.noTitle : RULE_MESSAGES.titleTooShort,
      })
      .max(RULE_LIMITS.title),
    description: z
      .string(RULE_MESSAGES.noDescription)
      .trim()
      .min(1, RULE_MESSAGES.noDescription)
      .max(RULE_LIMITS.description),
    category: ruleCategorySchema,
    severity: ruleSeveritySchema,
    scopeType: scopeTypeSchema,
    scopeId: z
      .uuid()
      .nullable()
      .optional()
      .transform((value) => value ?? null),
  })
  .superRefine((value, ctx) => {
    if (value.scopeType === "tenant") {
      if (value.scopeId !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["scopeId"],
          message: "Regra de escopo tenant não leva projeto nem repositório.",
        });
      }
      return;
    }
    if (value.scopeId === null) {
      ctx.addIssue({
        code: "custom",
        path: ["scopeId"],
        message: value.scopeType === "project" ? RULE_MESSAGES.noProject : RULE_MESSAGES.noRepository,
      });
    }
  });
export type RuleInput = z.infer<typeof ruleInputSchema>;

/** Query de GET /rules. `effectiveForRepositoryId` só traz regras ativas. */
export const listRulesQuerySchema = pageQuerySchema
  .extend({
    status: ruleStatusSchema.optional(),
    severity: ruleSeveritySchema.optional(),
    category: ruleCategorySchema.optional(),
    effectiveForRepositoryId: z.uuid().optional(),
  })
  .refine((value) => !value.effectiveForRepositoryId || !value.status || value.status === "active", {
    path: ["status"],
    message: "As regras efetivas de um repositório são sempre as ativas.",
  });
export type ListRulesQuery = z.infer<typeof listRulesQuerySchema>;

export const RULE_DECISION_ACTIONS = ["approve", "reject", "archive"] as const;
export const ruleDecisionSchema = z.object({ action: z.enum(RULE_DECISION_ACTIONS) });
export type RuleDecision = z.infer<typeof ruleDecisionSchema>;
export type RuleDecisionAction = RuleDecision["action"];
