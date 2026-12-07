// Juiz de consistência regra × regra (ADR-0007; feature 005). Interface sem fornecedor: o adapter da Claude
// API e o fake a implementam. O pacote não grava nada: devolve o consumo para quem chama gravar
// `ai_usage_records` (também quando a resposta é descartada: ver `AiOutputError.usages`).
import type { AiUsage } from "../usage.js";

/** Uma versão de regra como o juiz a vê. */
export interface RuleForJudgment {
  ruleVersionId: string;
  title: string;
  description: string;
  category: string;
  severity: string;
}

export interface RuleConsistencyInput {
  /** A regra que acabou de ganhar versão (ou de ser aprovada). */
  subject: RuleForJudgment;
  /** Regras ativas que podem valer junto com ela. */
  candidates: RuleForJudgment[];
}

export interface RuleConsistencyConflict {
  /** Versão da candidata que conflita com a regra em análise. */
  ruleVersionId: string;
  /** Explicação em pt-BR, pronta para exibir. */
  explanation: string;
}

export interface RuleConsistencyVerdict {
  conflicts: RuleConsistencyConflict[];
  /**
   * Consumo da chamada: uma entrada por modelo que respondeu (mais de uma quando a recusa do modelo pedido
   * passa para o modelo de fallback). Vazio quando não houve chamada (sem candidatas).
   */
  usages: AiUsage[];
}

export interface RuleConsistencyJudge {
  judge(input: RuleConsistencyInput): Promise<RuleConsistencyVerdict>;
}
