// Juiz de um feedback do dev (feature 012; ADR-0007 e ADR-0014): o texto é comparado com as regras ativas que
// valem para o repositório, com os trechos mais próximos da base de conhecimento e com os critérios de aceite
// da versão atual da spec. Interface sem fornecedor: o adapter da Claude API e o fake a implementam. O pacote
// não grava nada: devolve o consumo para quem chama gravar `ai_usage_records` (também quando a resposta é
// descartada: ver `AiOutputError.usages`).
import type { RuleForJudgment } from "../consistency/judge.js";
import type { SpecConflict } from "../spec-conflict/judge.js";
import type { AiUsage } from "../usage.js";

/** Trecho da base de conhecimento, com a citação do documento. */
export interface ChunkForJudgment {
  documentVersionId: string;
  documentTitle: string;
  documentVersion: number;
  content: string;
}

export interface CriterionForJudgment {
  /** `AC-n`. */
  code: string;
  text: string;
}

export interface FeedbackConflictInput {
  /** O feedback (dado do tenant; nunca é logado). */
  text: string;
  /** No máximo `SPEC_CONFLICT_MAX_RULES` por chamada. */
  rules: RuleForJudgment[];
  /** No máximo `FEEDBACK_CONFLICT_MAX_CHUNKS`. */
  chunks: ChunkForJudgment[];
  acceptanceCriteria: CriterionForJudgment[];
  /** O mesmo feedback vai em mais de uma chamada seguida (mais de um lote de regras). */
  cacheText?: boolean;
}

export interface DocumentConflict {
  /** Versão do documento de onde veio o trecho que o feedback contraria. */
  documentVersionId: string;
  /** Explicação em pt-BR, pronta para exibir. */
  explanation: string;
}

export interface ScopeChangeVerdict {
  detected: boolean;
  /** Códigos dos critérios de aceite que o feedback altera ou remove. */
  affectedAcceptanceCriteria: string[];
  explanation: string | null;
}

export interface FeedbackConflictVerdict {
  conflicts: SpecConflict[];
  documentConflicts: DocumentConflict[];
  scopeChange: ScopeChangeVerdict;
  /** Uma entrada por modelo que respondeu; vazio quando não houve chamada (nada a comparar). */
  usages: AiUsage[];
}

export interface FeedbackConflictJudge {
  judge(input: FeedbackConflictInput): Promise<FeedbackConflictVerdict>;
}

export const NO_SCOPE_CHANGE: ScopeChangeVerdict = {
  detected: false,
  affectedAcceptanceCriteria: [],
  explanation: null,
};

/** Sem regras, trechos nem critérios não há o que julgar. */
export const hasNothingToJudge = (input: FeedbackConflictInput) =>
  input.rules.length === 0 && input.chunks.length === 0 && input.acceptanceCriteria.length === 0;
