// Juiz fake do feedback (AI_PROVIDER=fake, só com NODE_ENV=test): determinístico, sem rede. Conflita só nos
// casos fixos abaixo; os testes conferem as chamadas e programam falhas.
import {
  hasNothingToJudge,
  NO_SCOPE_CHANGE,
  type DocumentConflict,
  type FeedbackConflictInput,
  type FeedbackConflictJudge,
  type FeedbackConflictVerdict,
} from "../feedback-conflict/judge.js";
import { buildFeedbackConflictMessage } from "../feedback-conflict/prompt.v1.js";
import type { SpecConflict } from "../spec-conflict/judge.js";
import type { AiUsage } from "../usage.js";
import { FAKE_AI_PROVIDER } from "./judge.js";

export const FAKE_FEEDBACK_CONFLICT_MODEL = "fake-feedback-conflict";

/**
 * O que o fake julga em conflito (spec 012):
 * - `rules`: regra (pelo começo do título, sem maiúsculas) e frase presente no feedback;
 * - `document`: um trecho com `chunkPhrase` e um feedback com `feedbackWord` e uma das `feedbackPhrases`;
 * - `scope`: um feedback com `feedbackPhrase` e um critério de aceite com `criterionWord`.
 */
export const FAKE_AI_FEEDBACK_CONFLICTS = {
  rules: [
    {
      // Cenários "Feedback em conflito com regra blocker" e os de override.
      ruleTitle: "Nunca registrar dados pessoais em logs",
      phrase: "logar o CPF",
      explanation:
        "O feedback pede para registrar o CPF do cliente nos logs, e a regra proíbe registrar dados pessoais em logs.",
    },
    {
      // Cenários "Regra warning exige justificativa" e "Regra warning com justificativa".
      ruleTitle: "Evitar dependências novas sem ADR",
      phrase: "adicionar a lib",
      explanation:
        "O feedback pede uma dependência nova, e a regra pede um ADR antes de adicionar dependências.",
    },
  ],
  // Cenário "Conflito com trecho da base de conhecimento".
  document: {
    chunkPhrase: "enviar CPF",
    feedbackWord: "CPF",
    feedbackPhrases: ["serviço externo", "terceiros"],
    explanation:
      "O feedback manda enviar o CPF do cliente a um serviço externo, e o documento proíbe enviar CPF a terceiros.",
  },
  // Cenário "Mudança de escopo volta ao PO".
  scope: {
    feedbackPhrase: "não precisa mandar e-mail",
    criterionWord: "e-mail",
    explanation:
      "O feedback dispensa o e-mail de confirmação, e o critério de aceite exige que o usuário o receba.",
  },
} as const;

const normalize = (text: string) => text.trim().toLowerCase();

export class FakeFeedbackConflictJudge implements FeedbackConflictJudge {
  /** Entradas recebidas, na ordem das chamadas. */
  readonly calls: FeedbackConflictInput[] = [];
  private nextFailure: Error | ((input: FeedbackConflictInput) => Error) | null = null;

  /** O próximo julgamento falha com este erro (uma vez). */
  failNext(error: Error | ((input: FeedbackConflictInput) => Error)): void {
    this.nextFailure = error;
  }

  /** Consumo estável, proporcional ao tamanho da mensagem (para os testes de `ai_usage_records`). */
  usageOf(input: FeedbackConflictInput, outputTokens = 0): AiUsage {
    const { textBlock, contextBlock } = buildFeedbackConflictMessage(input);
    return {
      provider: FAKE_AI_PROVIDER,
      model: FAKE_FEEDBACK_CONFLICT_MODEL,
      inputTokens: Math.ceil((textBlock.length + contextBlock.length) / 4),
      outputTokens,
    };
  }

  async judge(input: FeedbackConflictInput): Promise<FeedbackConflictVerdict> {
    if (hasNothingToJudge(input)) {
      return { conflicts: [], documentConflicts: [], scopeChange: NO_SCOPE_CHANGE, usages: [] };
    }
    this.calls.push(input);
    if (this.nextFailure) {
      const error = this.nextFailure;
      this.nextFailure = null;
      throw typeof error === "function" ? error(input) : error;
    }
    const content = normalize(input.text);
    const known = FAKE_AI_FEEDBACK_CONFLICTS;

    const conflicts: SpecConflict[] = [];
    for (const rule of input.rules) {
      const match = known.rules.find(
        (conflict) =>
          normalize(rule.title).startsWith(normalize(conflict.ruleTitle)) &&
          content.includes(normalize(conflict.phrase)),
      );
      if (match)
        conflicts.push({ ruleVersionId: rule.ruleVersionId, explanation: match.explanation });
    }

    const documentConflicts: DocumentConflict[] = [];
    const asksToSend =
      content.includes(normalize(known.document.feedbackWord)) &&
      known.document.feedbackPhrases.some((phrase) => content.includes(normalize(phrase)));
    if (asksToSend) {
      const seen = new Set<string>();
      for (const chunk of input.chunks) {
        // A extração de PDF pode quebrar a linha no meio da frase.
        const text = normalize(chunk.content).replace(/\s+/g, " ");
        if (!text.includes(normalize(known.document.chunkPhrase))) continue;
        if (seen.has(chunk.documentVersionId)) continue;
        seen.add(chunk.documentVersionId);
        documentConflicts.push({
          documentVersionId: chunk.documentVersionId,
          explanation: known.document.explanation,
        });
      }
    }

    const affected = content.includes(normalize(known.scope.feedbackPhrase))
      ? input.acceptanceCriteria
          .filter((criterion) => normalize(criterion.text).includes(known.scope.criterionWord))
          .map((criterion) => criterion.code)
      : [];
    const scopeChange =
      affected.length > 0
        ? {
            detected: true,
            affectedAcceptanceCriteria: affected,
            explanation: known.scope.explanation as string,
          }
        : NO_SCOPE_CHANGE;

    const found = conflicts.length + documentConflicts.length + affected.length;
    return {
      conflicts,
      documentConflicts,
      scopeChange,
      usages: [this.usageOf(input, found * 40)],
    };
  }
}
