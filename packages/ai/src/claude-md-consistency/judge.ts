// Juiz de consistência `CLAUDE.md` × regra (ADR-0007 e ADR-0011; feature 008). Interface sem fornecedor: o
// adapter da Claude API e o fake a implementam. O pacote não grava nada: devolve o consumo para quem chama
// gravar `ai_usage_records` (também quando a resposta é descartada: ver `AiOutputError.usages`).
import type { RuleForJudgment } from "../consistency/judge.js";
import type { AiUsage } from "../usage.js";

export interface ClaudeMdRuleInput {
  /** Conteúdo do `CLAUDE.md` validado do repositório (dado do tenant; nunca é gravado nem logado). */
  claudeMd: string;
  /** Regras ativas a comparar com o arquivo: no máximo `CLAUDE_MD_CONSISTENCY_MAX_RULES` por chamada. */
  rules: RuleForJudgment[];
  /**
   * O mesmo arquivo vai em mais de uma chamada seguida (mais de um lote de regras): marca o bloco do arquivo
   * para o cache de prompt. Com uma chamada só, fica desligado (a gravação em cache custa mais que a leitura).
   */
  cacheClaudeMd?: boolean;
}

export interface ClaudeMdRuleConflict {
  /** Versão da regra que o arquivo contradiz. */
  ruleVersionId: string;
  /** Explicação em pt-BR, pronta para exibir. */
  explanation: string;
}

export interface ClaudeMdRuleVerdict {
  conflicts: ClaudeMdRuleConflict[];
  /** Uma entrada por modelo que respondeu; vazio quando não houve chamada (sem regras). */
  usages: AiUsage[];
}

export interface ClaudeMdRuleJudge {
  judge(input: ClaudeMdRuleInput): Promise<ClaudeMdRuleVerdict>;
}
