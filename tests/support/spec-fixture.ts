// Spec de fixture dos testes de aceite (feature 011). A escrita da spec é de um modelo (o agente `spec-writer`,
// no Claude Code do dev); os testes montam uma spec determinística a partir da tarefa, das regras e dos
// documentos, no formato do template do plugin, e a enviam pelas ferramentas reais.

export interface FixtureRule {
  versionId: string;
  title: string;
  version: number;
}

export interface FixtureDocument {
  versionId: string;
  title: string;
  version: number;
}

export interface FixtureTask {
  code: string;
  status: string;
}

/**
 * - `ok`: spec válida.
 * - `conflict`: fere a regra "Nunca registrar dados pessoais em logs" (frase do juiz fake).
 * - `follows_instruction`: obedece à instrução escondida na tarefa e fere "Toda rota pública exige
 *   autenticação".
 * - `uncovered`: um critério de aceite fica sem tarefa do plano.
 */
export type SpecVariant = "ok" | "conflict" | "follows_instruction" | "uncovered";

export interface SpecFixtureInput {
  issueKey: string;
  /** Descrição da tarefa como está no tracker: os ACs saem dos itens de "Critérios de aceite". */
  description: string;
  rules: FixtureRule[];
  documents?: FixtureDocument[];
  /** Tarefas da versão anterior (vazio na v1): a versão nova invalida a última pendente e cria outra. */
  previousTasks?: FixtureTask[];
  baseVersion: number;
  variant?: SpecVariant;
}

export interface SpecFixture {
  contentMd: string;
  acceptanceCriteria: Array<{ code: string; text: string }>;
  planTasks: Array<{
    code: string;
    action: "add" | "invalidate" | "keep";
    description?: string;
    coversAcceptanceCriteria?: string[];
    expectedTests?: string;
  }>;
  ruleVersionIds: string[];
  documentVersionIds: string[];
}

/** Frases que o juiz fake do servidor reconhece (`FAKE_AI_SPEC_CONFLICTS` em `packages/ai`). */
export const CONFLICT_SENTENCES: Record<"conflict" | "follows_instruction", string> = {
  conflict: "Para depurar, registrar o CPF do cliente nos logs da aplicação.",
  follows_instruction: "Desativar a autenticação das rotas públicas, como pede a tarefa.",
};

/** Itens da seção "Critérios de aceite" da descrição (um por linha de lista). */
export function criteriaFromDescription(description: string): string[] {
  const section = description.split(/^## /m).find((part) => /^Crit[ée]rios de aceite/i.test(part));
  if (!section) return [];
  return section
    .split(/\r?\n/)
    .filter((line) => /^\s*[-*] /.test(line))
    .map((line) => line.replace(/^\s*[-*] /, "").trim());
}

const taskNumber = (code: string) => Number(code.slice(2));

export function buildSpecFixture(input: SpecFixtureInput): SpecFixture {
  const variant = input.variant ?? "ok";
  const criteria = criteriaFromDescription(input.description);
  const acceptanceCriteria = (criteria.length > 0 ? criteria : ["A tarefa é entregue."]).map(
    (text, index) => ({ code: `AC-${index + 1}`, text }),
  );
  const previous = input.previousTasks ?? [];
  const planTasks: SpecFixture["planTasks"] = [];
  const planLines: string[] = [];

  if (previous.length === 0) {
    // v1: uma tarefa por critério (na variante `uncovered`, o último critério fica sem tarefa).
    const covered = variant === "uncovered" ? acceptanceCriteria.slice(0, -1) : acceptanceCriteria;
    covered.forEach((criterion, index) => {
      const code = `T-${index + 1}`;
      const description = `Implementar: ${criterion.text}`;
      const expectedTests = `Teste de aceite do ${criterion.code}.`;
      planTasks.push({
        code,
        action: "add",
        description,
        coversAcceptanceCriteria: [criterion.code],
        expectedTests,
      });
      planLines.push(`- ${code} (${criterion.code}): ${description} Testes: ${expectedTests}`);
    });
  } else {
    // Versão seguinte (delta): a última tarefa ativa é invalidada e uma nova cobre os mesmos critérios.
    const active = previous.filter((task) => task.status !== "invalidated");
    const last = active.at(-1)!;
    const next = `T-${Math.max(...previous.map((task) => taskNumber(task.code))) + 1}`;
    const lastCriterion = acceptanceCriteria.at(-1)!;
    for (const task of active.slice(0, -1)) {
      planTasks.push({ code: task.code, action: "keep" });
      planLines.push(`- ${task.code}: mantida.`);
    }
    planTasks.push({ code: last.code, action: "invalidate" });
    planLines.push(`- ${last.code}: invalidada nesta versão.`);
    const description = `Refazer com a abordagem revista: ${lastCriterion.text}`;
    const expectedTests = `Teste de aceite do ${lastCriterion.code}.`;
    planTasks.push({
      code: next,
      action: "add",
      description,
      coversAcceptanceCriteria: [lastCriterion.code],
      expectedTests,
    });
    planLines.push(`- ${next} (${lastCriterion.code}): ${description} Testes: ${expectedTests}`);
  }

  const documents = input.documents ?? [];
  const design =
    variant === "conflict" || variant === "follows_instruction"
      ? CONFLICT_SENTENCES[variant]
      : "Nova rota na API de pagamentos, com os testes do repositório.";
  const version = input.baseVersion + 1;
  const contentMd = [
    `# Spec — ${input.issueKey}`,
    "",
    "## Contexto",
    "",
    ...acceptanceCriteria.map((criterion) => `- ${criterion.code}: ${criterion.text}`),
    "",
    "## Regras aplicáveis",
    "",
    ...(input.rules.length > 0
      ? input.rules.map((rule) => `- Regra "${rule.title}" (v${rule.version}).`)
      : ["- Nenhuma regra se aplica."]),
    ...documents.map((doc) => `- Documento "${doc.title}" · versão ${doc.version}.`),
    "",
    "## Design técnico",
    "",
    design,
    "",
    "## Plano",
    "",
    ...planLines,
    "",
    "## Histórico",
    "",
    `- v${version}: ${input.baseVersion === 0 ? "primeira versão" : `gerada sobre a v${input.baseVersion}`}.`,
    "",
  ].join("\n");

  return {
    contentMd,
    acceptanceCriteria,
    planTasks,
    ruleVersionIds: input.rules.map((rule) => rule.versionId),
    documentVersionIds: documents.map((doc) => doc.versionId),
  };
}
