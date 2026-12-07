// Juiz fake de consistência (AI_PROVIDER=fake, só com NODE_ENV=test): determinístico, sem rede.
// Conflita só nos pares fixos de títulos; os testes conferem as chamadas e programam falhas.
import type {
  RuleConsistencyConflict,
  RuleConsistencyInput,
  RuleConsistencyJudge,
  RuleConsistencyVerdict,
} from "../consistency/judge.js";
import { buildRuleConsistencyMessage } from "../consistency/prompt.v1.js";

export const FAKE_AI_PROVIDER = "fake";
export const FAKE_RULE_CONSISTENCY_MODEL = "fake-rule-consistency";

/** Pares de títulos que o fake julga em conflito (em qualquer ordem), com a explicação devolvida. */
export const FAKE_AI_CONFLICTS: ReadonlyArray<{
  titles: readonly [string, string];
  explanation: string;
}> = [
  {
    // Cenário "Regras em conflito" da spec 005.
    titles: ["Logs devem incluir o CPF para rastreio", "Nunca registrar dados pessoais em logs"],
    explanation:
      "Uma regra exige o CPF nos logs e a outra proíbe registrar dados pessoais; o CPF é um dado pessoal.",
  },
];

const normalize = (title: string) => title.trim().toLowerCase();

function conflictBetween(a: string, b: string): string | null {
  const pair = [normalize(a), normalize(b)].sort().join("\n");
  for (const conflict of FAKE_AI_CONFLICTS) {
    if (conflict.titles.map(normalize).sort().join("\n") === pair) return conflict.explanation;
  }
  return null;
}

export class FakeRuleConsistencyJudge implements RuleConsistencyJudge {
  /** Entradas recebidas, na ordem das chamadas. */
  readonly calls: RuleConsistencyInput[] = [];
  private nextFailure: Error | null = null;

  /** O próximo julgamento falha com este erro (uma vez). */
  failNext(error: Error): void {
    this.nextFailure = error;
  }

  async judge(input: RuleConsistencyInput): Promise<RuleConsistencyVerdict> {
    this.calls.push(input);
    if (this.nextFailure) {
      const error = this.nextFailure;
      this.nextFailure = null;
      throw error;
    }
    const conflicts: RuleConsistencyConflict[] = [];
    for (const candidate of input.candidates) {
      const explanation = conflictBetween(input.subject.title, candidate.title);
      if (explanation) conflicts.push({ ruleVersionId: candidate.ruleVersionId, explanation });
    }
    // Consumo estável, proporcional ao tamanho da mensagem (para os testes de `ai_usage_records`).
    const { text } = buildRuleConsistencyMessage(input);
    return {
      conflicts,
      usage: {
        provider: FAKE_AI_PROVIDER,
        model: FAKE_RULE_CONSISTENCY_MODEL,
        inputTokens: Math.ceil(text.length / 4),
        outputTokens: conflicts.length * 40,
      },
    };
  }
}
