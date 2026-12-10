import { z } from "zod";

// Schemas dos templates de tarefa (feature 004) espelhando contracts/openapi.yaml.
// Mensagens são os textos da spec (specs/features/004-perfil-empresa-templates/spec.md).

export const ISSUE_TYPES = ["feature", "bug", "chore", "spike"] as const;
export const issueTypeSchema = z.enum(ISSUE_TYPES);
export type IssueType = z.infer<typeof issueTypeSchema>;

/** Nome do tipo nos textos da interface. */
export const ISSUE_TYPE_LABELS: Readonly<Record<IssueType, string>> = {
  feature: "Feature",
  bug: "Bug",
  chore: "Chore",
  spike: "Spike",
};

export const ISSUE_TEMPLATE_MESSAGES = {
  saved: "Template salvo.",
  noFields: "Adicione ao menos um campo.",
  duplicateKey: "Cada campo precisa de uma chave única.",
  duplicateLabel: "Cada campo precisa de um rótulo único.",
  duplicate: (type: string) => `Já existe um template para ${type} neste escopo. Edite o existente.`,
  modelCopied: "Modelo copiado. Cole na descrição da tarefa no Jira.",
  /** Fora da tabela de textos da spec: confirmado na aprovação do mockup. */
  immutableScope: "O tipo e o escopo de um template não podem ser alterados.",
} as const;

export const ISSUE_TEMPLATE_FIELD_KEY_PATTERN = "^[a-z][a-z0-9_]*$";

export const ISSUE_TEMPLATE_LIMITS = {
  fields: 50,
  key: 60,
  label: 120,
  help: 500,
  example: 2000,
} as const;

const key = z
  .string()
  .regex(new RegExp(ISSUE_TEMPLATE_FIELD_KEY_PATTERN))
  .max(ISSUE_TEMPLATE_LIMITS.key);

export const issueTemplateFieldSchema = z.object({
  key,
  label: z.string().min(1).max(ISSUE_TEMPLATE_LIMITS.label),
  required: z.boolean(),
  help: z.string().max(ISSUE_TEMPLATE_LIMITS.help).nullable().optional(),
  example: z.string().max(ISSUE_TEMPLATE_LIMITS.example).nullable().optional(),
});
export type IssueTemplateField = z.infer<typeof issueTemplateFieldSchema>;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => value || null);

const fieldInputSchema = z.object({
  key,
  // Uma linha só: o rótulo vira o título `## <rótulo>` da seção na descrição da tarefa.
  label: z
    .string()
    .trim()
    .min(1)
    .max(ISSUE_TEMPLATE_LIMITS.label)
    .refine((value) => !/[\r\n]/.test(value), "O rótulo precisa ficar em uma linha só."),
  required: z.boolean(),
  help: optionalText(ISSUE_TEMPLATE_LIMITS.help),
  example: optionalText(ISSUE_TEMPLATE_LIMITS.example),
});

export const issueTemplateSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid().nullable().optional(),
  issueType: issueTypeSchema,
  fields: z.array(issueTemplateFieldSchema).min(1).max(ISSUE_TEMPLATE_LIMITS.fields),
  version: z.int().min(1),
});
export type IssueTemplate = z.infer<typeof issueTemplateSchema>;

export const issueTemplateListSchema = z.object({ data: z.array(issueTemplateSchema).optional() });

export const listIssueTemplatesQuerySchema = z.object({ projectId: z.uuid().optional() });
export type ListIssueTemplatesQuery = z.infer<typeof listIssueTemplatesQuerySchema>;

/** Rótulo como a leitura das seções da descrição o compara: sem as pontas e sem diferenciar maiúsculas. */
const comparableLabel = (label: string) =>
  label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

/**
 * Corpo de POST e PUT /issue-templates, com as mensagens da spec: ao menos um campo, chave única e
 * rótulo único. O domínio (packages/domain) repete as regras antes de gravar.
 */
export const issueTemplateInputSchema = z
  .object({
    projectId: z
      .uuid()
      .nullable()
      .optional()
      .transform((value) => value ?? null),
    issueType: issueTypeSchema,
    fields: z
      .array(fieldInputSchema, ISSUE_TEMPLATE_MESSAGES.noFields)
      .min(1, ISSUE_TEMPLATE_MESSAGES.noFields)
      .max(ISSUE_TEMPLATE_LIMITS.fields),
  })
  .superRefine((value, ctx) => {
    const keys = new Set<string>();
    const labels = new Set<string>();
    value.fields.forEach((field, index) => {
      if (keys.has(field.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["fields", index, "key"],
          message: ISSUE_TEMPLATE_MESSAGES.duplicateKey,
        });
      }
      keys.add(field.key);
      const label = comparableLabel(field.label);
      if (labels.has(label)) {
        ctx.addIssue({
          code: "custom",
          path: ["fields", index, "label"],
          message: ISSUE_TEMPLATE_MESSAGES.duplicateLabel,
        });
      }
      labels.add(label);
    });
  });
export type IssueTemplateInput = z.infer<typeof issueTemplateInputSchema>;
