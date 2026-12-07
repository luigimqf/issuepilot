/** Consumo de uma chamada de IA, no formato de `ai_usage_records` (quem chama grava a linha). */
export interface AiUsage {
  /** `anthropic`, `voyage` ou `fake` (testes). */
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export type AiOutputErrorReason = "refusal" | "truncated" | "invalid_output" | "not_configured";

/**
 * A resposta do modelo não pôde ser usada (recusa, corte por tamanho, saída fora do formato) ou o cliente
 * não está configurado. A mensagem é sempre fixa: nunca leva a saída do modelo nem o texto das regras.
 * `usages` traz o consumo da resposta que veio e foi descartada (a chamada foi cobrada e precisa ir para
 * `ai_usage_records`); vazio quando nenhuma chamada chegou a ser feita.
 */
export class AiOutputError extends Error {
  constructor(
    readonly reason: AiOutputErrorReason,
    message: string,
    readonly usages: readonly AiUsage[] = [],
  ) {
    super(message);
    this.name = "AiOutputError";
  }

  /** Recusa, corte e formato: a resposta veio, foi cobrada e não serve (conta para o teto de falhas). */
  get billed(): boolean {
    return this.reason !== "not_configured";
  }
}
