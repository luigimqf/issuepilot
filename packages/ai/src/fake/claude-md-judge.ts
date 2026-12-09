// Juiz fake de `CLAUDE.md` × regra (AI_PROVIDER=fake, só com NODE_ENV=test): determinístico, sem rede.
// Conflita só nos pares fixos de regra e trecho do arquivo; os testes conferem as chamadas e programam falhas.
import type {
  ClaudeMdRuleConflict,
  ClaudeMdRuleInput,
  ClaudeMdRuleJudge,
  ClaudeMdRuleVerdict,
} from "../claude-md-consistency/judge.js";
import { buildClaudeMdConsistencyMessage } from "../claude-md-consistency/prompt.v1.js";
import type { AiUsage } from "../usage.js";
import { FAKE_AI_PROVIDER } from "./judge.js";

export const FAKE_CLAUDE_MD_CONSISTENCY_MODEL = "fake-claude-md-consistency";

/** Regra (pelo título) e trecho do arquivo que o fake julga em conflito, com a explicação devolvida. */
export const FAKE_AI_CLAUDE_MD_CONFLICTS: ReadonlyArray<{
  ruleTitle: string;
  excerpt: string;
  explanation: string;
}> = [
  {
    // Cenário "CLAUDE.md em conflito com regra" da spec 008 (o arquivo é o de `acme/public-api` no fake de GitHub).
    ruleTitle: "Toda rota pública exige autenticação",
    excerpt: "rotas de /public não exigem autenticação",
    explanation:
      "O arquivo diz que as rotas de /public não exigem autenticação, e a regra exige autenticação em toda rota pública.",
  },
];

const normalize = (text: string) => text.trim().toLowerCase();

export class FakeClaudeMdRuleJudge implements ClaudeMdRuleJudge {
  /** Entradas recebidas, na ordem das chamadas. */
  readonly calls: ClaudeMdRuleInput[] = [];
  private nextFailure: {
    error: Error | ((input: ClaudeMdRuleInput) => Error);
    successesBefore: number;
  } | null = null;

  /** Um julgamento falha com este erro (uma vez): o próximo, ou o que vier depois de `successesBefore` sucessos. */
  failNext(
    error: Error | ((input: ClaudeMdRuleInput) => Error),
    options: { successesBefore?: number } = {},
  ): void {
    this.nextFailure = { error, successesBefore: options.successesBefore ?? 0 };
  }

  /** Consumo estável, proporcional ao tamanho da mensagem (para os testes de `ai_usage_records`). */
  usageOf(input: ClaudeMdRuleInput, outputTokens = 0): AiUsage {
    const { claudeMdBlock, rulesBlock } = buildClaudeMdConsistencyMessage(input);
    return {
      provider: FAKE_AI_PROVIDER,
      model: FAKE_CLAUDE_MD_CONSISTENCY_MODEL,
      inputTokens: Math.ceil((claudeMdBlock.length + rulesBlock.length) / 4),
      outputTokens,
    };
  }

  async judge(input: ClaudeMdRuleInput): Promise<ClaudeMdRuleVerdict> {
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
    const content = normalize(input.claudeMd);
    const conflicts: ClaudeMdRuleConflict[] = [];
    for (const rule of input.rules) {
      const known = FAKE_AI_CLAUDE_MD_CONFLICTS.find(
        (conflict) =>
          normalize(conflict.ruleTitle) === normalize(rule.title) &&
          content.includes(normalize(conflict.excerpt)),
      );
      if (known)
        conflicts.push({ ruleVersionId: rule.ruleVersionId, explanation: known.explanation });
    }
    return { conflicts, usages: [this.usageOf(input, conflicts.length * 40)] };
  }
}
