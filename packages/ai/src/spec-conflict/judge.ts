// Juiz de conflito de um texto (spec ou feedback) com as regras da empresa (ADR-0007 e ADR-0014; feature 011).
// Interface sem fornecedor: o adapter da Claude API e o fake a implementam. O pacote não grava nada: devolve o
// consumo para quem chama gravar `ai_usage_records` (também quando a resposta é descartada: ver
// `AiOutputError.usages`). A feature 012 acrescenta os trechos da base de conhecimento, os critérios de aceite
// e a mudança de escopo.
import type { RuleForJudgment } from "../consistency/judge.js";
import type { AiUsage } from "../usage.js";

export type SpecConflictSubject = "spec" | "feedback";

export interface SpecConflictInput {
  subject: SpecConflictSubject;
  /** Texto julgado (dado do tenant; nunca é logado). */
  text: string;
  /** Regras ativas que valem para o repositório: no máximo `SPEC_CONFLICT_MAX_RULES` por chamada. */
  rules: RuleForJudgment[];
  /**
   * O mesmo texto vai em mais de uma chamada seguida (mais de um lote de regras): marca o bloco do texto para
   * o cache de prompt. Com uma chamada só, fica desligado (a gravação em cache custa mais que a leitura).
   */
  cacheText?: boolean;
}

export interface SpecConflict {
  /** Versão da regra que o texto fere. */
  ruleVersionId: string;
  /** Explicação em pt-BR, pronta para exibir. */
  explanation: string;
}

export interface SpecConflictVerdict {
  conflicts: SpecConflict[];
  /** Uma entrada por modelo que respondeu; vazio quando não houve chamada (sem regras). */
  usages: AiUsage[];
}

export interface SpecConflictJudge {
  judge(input: SpecConflictInput): Promise<SpecConflictVerdict>;
}
