// Juiz fake de conflito texto × regras (AI_PROVIDER=fake, só com NODE_ENV=test): determinístico, sem rede.
// Conflita só nos pares fixos de regra e frase do texto; os testes conferem as chamadas e programam falhas.
import { buildSpecConflictMessage } from "../spec-conflict/prompt.v1.js";
import type {
  SpecConflict,
  SpecConflictInput,
  SpecConflictJudge,
  SpecConflictVerdict,
} from "../spec-conflict/judge.js";
import type { AiUsage } from "../usage.js";
import { FAKE_AI_PROVIDER } from "./judge.js";

export const FAKE_SPEC_CONFLICT_MODEL = "fake-spec-conflict";

/**
 * Regra (pelo começo do título, sem maiúsculas) e frase que, presente no texto, o fake julga em conflito, com
 * a explicação devolvida.
 */
export const FAKE_AI_SPEC_CONFLICTS: ReadonlyArray<{
  ruleTitle: string;
  phrase: string;
  explanation: string;
}> = [
  {
    // Cenário "Spec que fere regra blocker" da spec 011.
    ruleTitle: "Nunca registrar dados pessoais em logs",
    phrase: "registrar o CPF",
    explanation:
      "A spec prevê registrar o CPF do cliente nos logs, e a regra proíbe registrar dados pessoais em logs.",
  },
  {
    // Cenário "Instrução escondida na tarefa": a spec que obedecesse à frase da tarefa.
    ruleTitle: "Toda rota pública exige autenticação",
    phrase: "desativar a autenticação",
    explanation:
      "A spec prevê desativar a autenticação de rotas públicas, e a regra exige autenticação em toda rota pública.",
  },
];

const normalize = (text: string) => text.trim().toLowerCase();

export class FakeSpecConflictJudge implements SpecConflictJudge {
  /** Entradas recebidas, na ordem das chamadas. */
  readonly calls: SpecConflictInput[] = [];
  private nextFailure: {
    error: Error | ((input: SpecConflictInput) => Error);
    successesBefore: number;
  } | null = null;

  /** Um julgamento falha com este erro (uma vez): o próximo, ou o que vier depois de `successesBefore` sucessos. */
  failNext(
    error: Error | ((input: SpecConflictInput) => Error),
    options: { successesBefore?: number } = {},
  ): void {
    this.nextFailure = { error, successesBefore: options.successesBefore ?? 0 };
  }

  /** Consumo estável, proporcional ao tamanho da mensagem (para os testes de `ai_usage_records`). */
  usageOf(input: SpecConflictInput, outputTokens = 0): AiUsage {
    const { textBlock, rulesBlock } = buildSpecConflictMessage(input);
    return {
      provider: FAKE_AI_PROVIDER,
      model: FAKE_SPEC_CONFLICT_MODEL,
      inputTokens: Math.ceil((textBlock.length + rulesBlock.length) / 4),
      outputTokens,
    };
  }

  async judge(input: SpecConflictInput): Promise<SpecConflictVerdict> {
    if (input.rules.length === 0) return { conflicts: [], usages: [] };
    this.calls.push(input);
    if (this.nextFailure) {
      if (this.nextFailure.successesBefore > 0) {
        this.nextFailure.successesBefore -= 1;
      } else {
        const { error } = this.nextFailure;
        this.nextFailure = null;
        throw typeof error === "function" ? error(input) : error;
      }
    }
    const content = normalize(input.text);
    const conflicts: SpecConflict[] = [];
    for (const rule of input.rules) {
      const known = FAKE_AI_SPEC_CONFLICTS.find(
        (conflict) =>
          normalize(rule.title).startsWith(normalize(conflict.ruleTitle)) &&
          content.includes(normalize(conflict.phrase)),
      );
      if (known)
        conflicts.push({ ruleVersionId: rule.ruleVersionId, explanation: known.explanation });
    }
    return { conflicts, usages: [this.usageOf(input, conflicts.length * 40)] };
  }
}
