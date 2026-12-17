// Implementação e quality gates (feature 013; ADR-0017). Espelha contracts/openapi.yaml (schemas GateFinding,
// GateRunInput, GateRun e o corpo de /issues/{issueKey}/plan-tasks/{code}). Os textos são os da tabela
// "Textos da interface" da spec 013.
import { z } from "zod";
import type { IssueState } from "./integrations.js";
import { ACCEPTANCE_CRITERION_CODE_PATTERN, type PlanTask } from "./specs.js";

/** Os quatro gates bloqueantes, na ordem em que rodam. */
export const GATE_AGENTS = [
  "test_runner",
  "code_reviewer",
  "security_auditor",
  "acceptance_verifier",
] as const;
export const gateAgentSchema = z.enum(GATE_AGENTS);
export type GateAgent = z.infer<typeof gateAgentSchema>;

export const GATE_RESULTS = ["passed", "failed", "error"] as const;
export const gateResultSchema = z.enum(GATE_RESULTS);
export type GateResult = z.infer<typeof gateResultSchema>;

export const GATE_FINDING_SEVERITIES = ["critical", "major", "minor", "info"] as const;

export const GATE_LIMITS = {
  summary: 10_000,
  findings: 200,
  findingMessage: 2000,
  findingFile: 500,
  findingEvidence: 500,
  branchName: 255,
} as const;

export const COMMIT_SHA_PATTERN = "^[0-9a-f]{7,64}$";
export const commitShaSchema = z.string().regex(new RegExp(COMMIT_SHA_PATTERN));

/**
 * Achado de um gate. `message` e `evidence` levam só referência (nome do teste, `arquivo:linha`), nunca
 * código do cliente (spec 013, P8).
 */
export const gateFindingInputSchema = z.object({
  severity: z.enum(GATE_FINDING_SEVERITIES),
  file: z.string().max(GATE_LIMITS.findingFile).nullable().optional(),
  line: z.int().min(1).nullable().optional(),
  message: z.string().min(1).max(GATE_LIMITS.findingMessage),
  acceptanceCriterion: z
    .string()
    .regex(new RegExp(ACCEPTANCE_CRITERION_CODE_PATTERN))
    .nullable()
    .optional(),
  evidence: z.string().max(GATE_LIMITS.findingEvidence).nullable().optional(),
});

/** Corpo de POST /issues/{issueKey}/gate-runs. */
export const gateRunInputSchema = z
  .object({
    specVersion: z.int().min(1),
    iteration: z.int().min(1),
    agent: gateAgentSchema,
    result: gateResultSchema,
    summary: z.string().min(1).max(GATE_LIMITS.summary),
    findings: z.array(gateFindingInputSchema).max(GATE_LIMITS.findings),
    commitSha: commitShaSchema,
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime(),
  })
  .refine((run) => Date.parse(run.finishedAt) >= Date.parse(run.startedAt), {
    path: ["finishedAt"],
    message: "Não pode ser antes de startedAt.",
  });
export type GateRunInput = z.infer<typeof gateRunInputSchema>;

export const gateFindingSchema = z.object({
  severity: z.enum(GATE_FINDING_SEVERITIES),
  file: z.string().nullable().optional(),
  line: z.int().nullable().optional(),
  message: z.string(),
  acceptanceCriterion: z.string().nullable().optional(),
  evidence: z.string().nullable().optional(),
});
export type GateFinding = z.infer<typeof gateFindingSchema>;

export const gateRunSchema = z.object({
  id: z.uuid(),
  specVersion: z.int(),
  cycle: z.int(),
  iteration: z.int(),
  agent: gateAgentSchema,
  result: gateResultSchema,
  blocking: z.boolean(),
  summary: z.string(),
  findings: z.array(gateFindingSchema),
  commitSha: z.string(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});
export type GateRun = z.infer<typeof gateRunSchema>;

export const gateRunListSchema = z.object({ data: z.array(gateRunSchema) });
export type GateRunList = z.infer<typeof gateRunListSchema>;

/** Query de GET /issues/{issueKey}/gate-runs. */
export const listGateRunsQuerySchema = z.object({
  cycle: z.coerce.number().int().min(1).optional(),
  iteration: z.coerce.number().int().min(1).optional(),
});
export type ListGateRunsQuery = z.infer<typeof listGateRunsQuerySchema>;

/** Corpo de PATCH /issues/{issueKey}/plan-tasks/{code}. */
export const PLAN_TASK_CHANGES = ["done", "reverted"] as const;
export const planTaskChangeSchema = z.object({
  status: z.enum(PLAN_TASK_CHANGES),
  commitSha: commitShaSchema,
});
export type PlanTaskChangeInput = z.infer<typeof planTaskChangeSchema>;

/**
 * Iteração em curso, como aparece nos textos: em `implementing` (ou antes dele) é a próxima a abrir; nos gates e
 * depois deles, a que está gravada em `issues.gate_iteration`.
 */
export function currentGateIteration(state: IssueState, gateIteration: number): number {
  const next = state === "implementing" || state === "spec_approved";
  return Math.max(1, next ? gateIteration + 1 : gateIteration);
}

/**
 * A branch dedicada precisa conter a chave da tarefa, sem diferenciar maiúsculas: é por ela que o hook do plugin
 * acha a tarefa no `git push`. `PAG-42` não casa com `PAG-421` nem com `XPAG-42`.
 */
export const branchHasIssueKey = (branch: string, issueKey: string): boolean =>
  new RegExp(`(^|[^A-Z0-9])${issueKey}(?![0-9])`, "i").test(branch);

/** Nome aceito pelo Git para uma branch (as regras do `git check-ref-format --branch`). */
export const isValidBranchName = (name: string): boolean =>
  !/^$|^-|^@$|\.\.|@\{|[\s~^:?*[\\]|\.$/.test(name) &&
  ![...name].some((char) => char < " " || char === "\u007f") &&
  name.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));

/** Nome do gate nos textos e no plugin: `test_runner` → `test-runner`. */
export const gateAgentName = (agent: GateAgent): string => agent.replaceAll("_", "-");

/** O texto entra no meio de uma frase: sem o ponto final e numa linha só. */
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const inline = (value: string) => oneLine(value).replace(/[.\s]+$/, "");

const RESULT_LABELS: Record<GateResult, string> = {
  passed: "passou",
  failed: "falhou",
  error: "erro",
};

export const GATE_MESSAGES = {
  // Implementação
  started: (count: number, branch: string) =>
    `Implementando ${count} tarefa(s) do plano na branch ${branch}.`,
  taskDone: (code: string, commit: string) => `${code} concluída (${commit}).`,
  taskReverted: (code: string, commit: string) => `${code} revertida (${commit}).`,
  taskNotChangeable: (code: string, status: string) =>
    `A tarefa ${code} não pode ser marcada agora: ela está ${status}.`,
  wrongState:
    "A implementação só pode rodar nos estados spec_approved, implementing ou escalated.",
  otherRepository: (version: number, key: string, repository: string) =>
    `A spec v${version} de ${key} foi escrita para o repositório ${repository}. Rode /issue-pilot:dev nele.`,
  dirtyOnStart: (files: readonly string[]) =>
    `Há mudanças sem commit neste repositório: ${files.join(", ")}. Faça o commit ou guarde-as e rode /issue-pilot:dev de novo.`,
  /** A branch gravada na tarefa não está nesta cópia do repositório (texto de apoio). */
  branchMissing: (branch: string) =>
    `Não encontrei a branch ${branch} neste repositório. Traga-a com o Git e rode /issue-pilot:dev de novo.`,
  /** Nem o branch padrão remoto nem o local existem nesta cópia (texto de apoio). */
  baseMissing: (branch: string) =>
    `Não encontrei o branch padrão ${branch} neste repositório. Traga-o com o Git e rode /issue-pilot:dev de novo.`,
  wrongBranch: (branch: string) =>
    `Abra a branch ${branch}, que é a da tarefa, e tente de novo.`,
  unknownCommit: (commit: string) => `O commit ${commit} não está na branch atual.`,
  invalidBranch: (branch: string, key: string) =>
    `O nome de branch ${branch} não serve: ele precisa ser válido no Git, conter ${key} e não ser o branch padrão.`,
  /** 409 da ida a `implementing` com outra branch (texto de apoio). */
  otherBranch: (key: string, branch: string) => `A tarefa ${key} já tem a branch ${branch}.`,
  pendingDelta: (codes: readonly string[]) =>
    `Ainda há tarefas do plano a executar: ${codes.join(", ")}.`,
  // Quality gates
  running: (iteration: number, limit: number) =>
    `Rodando quality gates (iteração ${iteration} de ${limit})...`,
  resuming: (iteration: number, limit: number) =>
    `Retomando os quality gates (iteração ${iteration} de ${limit}).`,
  dirtyOnGates: (files: readonly string[]) =>
    `Há mudanças sem commit: ${files.join(", ")}. Faça o commit antes dos quality gates.`,
  readyForReview: (key: string) =>
    `Implementação pronta para revisão (checkpoint 2). Aprove com /issue-pilot:approve --id ${key} ou envie feedback.`,
  gatePassed: (agent: GateAgent) => `${gateAgentName(agent)} passou.`,
  gateFailed: (agent: GateAgent, summary: string, iteration: number, limit: number) =>
    `${gateAgentName(agent)} falhou: ${inline(summary)}. Corrigindo (iteração ${iteration} de ${limit}).`,
  /** 409 de um resultado com a tarefa fora de `quality_check`. */
  gatesClosed: (key: string, state: IssueState) =>
    `Os quality gates de ${key} não estão abertos: a tarefa está em ${state}.`,
  /** 409 de um resultado que não é da iteração aberta (texto de apoio). */
  staleIteration: (iteration: number) =>
    `O resultado não é da iteração atual dos quality gates (iteração ${iteration}).`,
  alreadyRecorded: (agent: GateAgent) =>
    `O ${gateAgentName(agent)} já foi registrado nesta iteração.`,
  escalated: (limit: number, key: string) =>
    `Os quality gates falharam ${limit} vezes. A tarefa foi escalada para você. Veja o relatório com /issue-pilot:status --id ${key}.`,
  escalatedByError: (agent: GateAgent, summary: string, key: string) =>
    `O gate ${gateAgentName(agent)} não pôde rodar: ${inline(summary)}. A tarefa foi escalada para você. Resolva e rode /issue-pilot:dev --id ${key}.`,
  secretFound: (commit: string, kind: string) => `Segredo no commit ${commit} (${kind}).`,
  /** Padrão genérico: quem confirma no código é o `security-auditor`. */
  possibleSecret: (commit: string, kind: string) =>
    `Possível segredo no commit ${commit} (${kind}): confira.`,
  dependenciesChecked: (files: readonly string[]) =>
    `Dependências verificadas: ${files.join(", ")}.`,
  dependenciesUnchanged: "Nenhum arquivo de dependências conhecido mudou nesta branch.",
  dependenciesNotChecked: (files: readonly string[], link: string) =>
    `Dependências não verificadas: ${files.join(", ")}. Confira-as com a ferramenta do projeto ou instale o osv-scanner: ${link}`,
  vulnerabilityBaseUnavailable:
    "Não foi possível consultar o osv.dev para verificar as dependências.",
  /** Recusa de um resultado que esconde a verificação; só o agente do gate lê (texto de apoio). */
  scanContradiction: (result: "failed" | "error") =>
    `A verificação de segurança deste commit deu ${result}: registre o gate com esse resultado.`,
  /** O scanner instalado rodou e falhou, e vale a verificação própria (texto de apoio). */
  scannerFailed: (tool: string) => `O ${tool} não terminou a verificação.`,
  introducedVulnerability: (name: string, version: string, id: string, severity: string) =>
    `${name} ${version}: ${id} (${severity})`,
  preexistingVulnerability: (name: string, version: string, id: string) =>
    `Já existia no branch padrão: ${name} ${version} (${id}).`,
  checkpoint2Unavailable:
    "A aprovação do checkpoint 2 ainda não está disponível nesta versão do plugin.",
  missingEvidence: (criterion: string) => `${criterion} sem evidência`,
  // Hook
  pushBlocked: (iteration: number) =>
    `Push bloqueado: os quality gates da iteração ${iteration} ainda não passaram.`,
  pushUnverified: (key: string) =>
    `Push bloqueado: não foi possível conferir os quality gates de ${key}. Tente de novo.`,
  // Relatório e comentário no issue tracker
  reportLine: (iteration: number, agent: GateAgent, result: GateResult, summary: string) =>
    `Iteração ${iteration}, ${gateAgentName(agent)}: ${RESULT_LABELS[result]}. ${oneLine(summary)}`,
  limitComment: (limit: number, dev: string) =>
    `Os quality gates falharam ${limit} vezes e a tarefa foi escalada para ${dev}.`,
  errorComment: (agent: GateAgent, dev: string) =>
    `O gate ${gateAgentName(agent)} não pôde rodar e a tarefa foi escalada para ${dev}.`,
} as const;

/** Critérios de aceite sem evidência nos itens do `acceptance_verifier`. */
export const criteriaWithoutEvidence = (
  findings: ReadonlyArray<Pick<GateFinding, "acceptanceCriterion" | "evidence">>,
): string[] =>
  findings.flatMap((finding) =>
    finding.acceptanceCriterion && !finding.evidence?.trim() ? [finding.acceptanceCriterion] : [],
  );

/**
 * Resumo de um resultado nos textos. O do `acceptance_verifier` que falhou sai dos próprios itens ("AC-3 sem
 * evidência"), não do texto do agente.
 */
export function gateRunSummary(
  run: Pick<GateRun, "agent" | "result" | "summary" | "findings">,
): string {
  if (run.agent !== "acceptance_verifier" || run.result !== "failed") return run.summary;
  const missing = criteriaWithoutEvidence(run.findings);
  return missing.length > 0 ? missing.map(GATE_MESSAGES.missingEvidence).join(", ") : run.summary;
}

function findingLine(finding: GateFinding): string {
  if (finding.acceptanceCriterion) {
    return finding.evidence?.trim()
      ? `  ${finding.acceptanceCriterion}: ${finding.evidence.trim()}`
      : `  ${GATE_MESSAGES.missingEvidence(finding.acceptanceCriterion)}`;
  }
  const place = finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""} ` : "";
  return `  [${finding.severity}] ${place}${finding.message}`;
}

/** O relatório: uma linha por resultado, seguida dos achados (no `acceptance_verifier`, cada AC e a evidência). */
export function gateReportLines(runs: readonly GateRun[]): string[] {
  return runs.flatMap((run) => [
    GATE_MESSAGES.reportLine(run.iteration, run.agent, run.result, gateRunSummary(run)),
    ...run.findings.map(findingLine),
  ]);
}

/** As tarefas do plano que valem no código: as concluídas e as reversões, cada uma com o commit. */
export function executedTaskLines(tasks: readonly PlanTask[]): string[] {
  return tasks.flatMap((task) => {
    const line =
      task.status === "done" && task.completedCommitSha
        ? GATE_MESSAGES.taskDone(task.code, task.completedCommitSha.slice(0, 7))
        : task.revertedCommitSha
          ? GATE_MESSAGES.taskReverted(task.code, task.revertedCommitSha.slice(0, 7))
          : null;
    return line ? [`${line} ${oneLine(task.description)}`] : [];
  });
}

/** Tamanho do resumo de cada gate no comentário do issue tracker. */
const COMMENT_SUMMARY_MAX = 300;

/** Comentário da escalada: o motivo e o que não passou em cada iteração, e por quê. */
export function escalationComment(input: {
  reason: "limit_reached" | "gate_error";
  limit: number;
  dev: string;
  /** Execuções do ciclo atual que contaram, da mais antiga para a mais nova. */
  runs: readonly GateRun[];
}): string {
  const failing = input.runs.filter((run) => run.result !== "passed");
  const broken = failing.findLast((run) => run.result === "error");
  const heading =
    input.reason === "gate_error" && broken
      ? GATE_MESSAGES.errorComment(broken.agent, input.dev)
      : GATE_MESSAGES.limitComment(input.limit, input.dev);
  return [
    heading,
    ...failing.map((run) => {
      const summary = oneLine(gateRunSummary(run));
      const short =
        summary.length > COMMENT_SUMMARY_MAX
          ? `${summary.slice(0, COMMENT_SUMMARY_MAX - 1)}…`
          : summary;
      return GATE_MESSAGES.reportLine(run.iteration, run.agent, run.result, short);
    }),
  ].join("\n");
}
