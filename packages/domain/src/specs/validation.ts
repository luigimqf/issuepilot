// Validação do conteúdo de uma versão de spec (RF-017; feature 011). Pura: o `save_spec` da API a chama
// antes da validação de conflito e de gravar. Confere o que é determinístico: as seções do `spec.md`, os
// critérios de aceite, os códigos das tarefas e a cobertura (todo AC com ao menos uma tarefa ativa).
import { normalizeFieldLabel } from "../issue-templates/template.js";

/** Seções obrigatórias do `spec.md`, detectadas pelo título (existem também em `packages/contracts`). */
export const SPEC_SECTION_TITLES = [
  "Contexto",
  "Regras aplicáveis",
  "Design técnico",
  "Plano",
  "Histórico",
] as const;

export const PLAN_TASK_STATUSES = ["pending", "done", "invalidated"] as const;
export type PlanTaskStatus = (typeof PLAN_TASK_STATUSES)[number];

/** Textos das recusas de conteúdo, da tabela da spec 011 (espelhados em `SPEC_MESSAGES`, de contracts). */
export const SPEC_VALIDATION_MESSAGES = {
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
} as const;

export interface SpecTaskChange {
  code: string;
  action: "add" | "invalidate" | "keep";
  description?: string;
  coversAcceptanceCriteria?: readonly string[];
  expectedTests?: string;
}

/** O que a validação lê de uma nova versão. */
export interface SpecVersionDraft {
  contentMd: string;
  acceptanceCriteria: ReadonlyArray<{ code: string; text: string }>;
  planTasks: readonly SpecTaskChange[];
}

/** Tarefa do plano como está gravada (todas as da spec, inclusive as invalidadas). */
export interface ExistingPlanTask {
  code: string;
  description: string;
  coversAcceptanceCriteria: readonly string[];
  expectedTests: string | null;
  status: PlanTaskStatus;
}

export interface ResultingPlanTask {
  code: string;
  description: string;
  coversAcceptanceCriteria: string[];
  expectedTests: string | null;
  status: PlanTaskStatus;
}

/** O plano depois da versão: o que gravar (`added`, `invalidated`) e a lista completa, em ordem de código. */
export interface ResultingPlan {
  added: string[];
  invalidated: string[];
  tasks: ResultingPlanTask[];
}

export interface SpecValidationError {
  field: "contentMd" | "acceptanceCriteria" | "planTasks";
  message: string;
}

export type SpecValidation =
  | { ok: true; plan: ResultingPlan }
  | { ok: false; errors: SpecValidationError[] };

const M = SPEC_VALIDATION_MESSAGES;

/** Títulos (de qualquer nível) do Markdown, fora de blocos de código, já normalizados. */
function headings(markdown: string): Set<string> {
  const found = new Set<string>();
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^\s*(```|~~~)/.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const title = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)?.[1];
    if (title) found.add(normalizeFieldLabel(title));
  }
  return found;
}

/** Seções obrigatórias que não aparecem como título no `spec.md`. */
export function missingSpecSections(contentMd: string): string[] {
  const present = headings(contentMd);
  return SPEC_SECTION_TITLES.filter((title) => !present.has(normalizeFieldLabel(title)));
}

const taskNumber = (code: string) => Number(code.slice(code.indexOf("-") + 1));

export function validateSpecVersion(
  draft: SpecVersionDraft,
  existing: readonly ExistingPlanTask[],
): SpecValidation {
  const errors: SpecValidationError[] = [];
  const fail = (field: SpecValidationError["field"], message: string) =>
    errors.push({ field, message });

  const missing = missingSpecSections(draft.contentMd);
  if (missing.length > 0) fail("contentMd", M.missingSections(missing));

  const criteria = new Set<string>();
  const duplicated = new Set<string>();
  for (const { code } of draft.acceptanceCriteria) {
    if (criteria.has(code) && !duplicated.has(code)) {
      duplicated.add(code);
      fail("acceptanceCriteria", M.duplicateCriterion(code));
    }
    criteria.add(code);
  }

  const byCode = new Map(existing.map((task) => [task.code, task]));
  const seen = new Set<string>();
  const added: ResultingPlanTask[] = [];
  const invalidated = new Set<string>();
  for (const change of draft.planTasks) {
    if (seen.has(change.code)) {
      fail("planTasks", M.duplicateTask(change.code));
      continue;
    }
    seen.add(change.code);
    const current = byCode.get(change.code);
    if (change.action === "add") {
      if (current) {
        fail("planTasks", M.taskCodeReused(change.code));
        continue;
      }
      const covers = [...new Set(change.coversAcceptanceCriteria ?? [])];
      const description = change.description?.trim() ?? "";
      const expectedTests = change.expectedTests?.trim() ?? "";
      // RF-017: cada tarefa do plano diz os critérios que cobre e os testes esperados.
      if (description === "" || covers.length === 0 || expectedTests === "") {
        fail("planTasks", M.addIncomplete(change.code));
        continue;
      }
      added.push({
        code: change.code,
        description,
        coversAcceptanceCriteria: covers,
        expectedTests,
        status: "pending",
      });
      continue;
    }
    if (!current) fail("planTasks", M.unknownTask(change.code));
    else if (current.status === "invalidated") fail("planTasks", M.alreadyInvalidated(change.code));
    else if (change.action === "invalidate") invalidated.add(change.code);
  }

  const tasks: ResultingPlanTask[] = [
    ...existing.map((task) => ({
      code: task.code,
      description: task.description,
      coversAcceptanceCriteria: [...task.coversAcceptanceCriteria],
      expectedTests: task.expectedTests,
      status: invalidated.has(task.code) ? ("invalidated" as const) : task.status,
    })),
    ...added,
  ].sort((a, b) => taskNumber(a.code) - taskNumber(b.code));

  const active = tasks.filter((task) => task.status !== "invalidated");
  const covered = new Set<string>();
  for (const task of active) {
    for (const code of task.coversAcceptanceCriteria) {
      if (criteria.has(code)) covered.add(code);
      else fail("planTasks", M.unknownCriterion(task.code, code));
    }
  }
  for (const code of criteria) {
    if (!covered.has(code)) fail("acceptanceCriteria", M.uncoveredCriterion(code));
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    plan: { added: added.map((task) => task.code), invalidated: [...invalidated], tasks },
  };
}
