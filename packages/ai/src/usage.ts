/** Consumo de uma chamada de IA, no formato de `ai_usage_records` (quem chama grava a linha). */
export interface AiUsage {
  /** `anthropic`, `voyage` ou `fake` (testes). */
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/** A resposta do modelo não pôde ser usada (recusa, corte por tamanho, saída fora do formato). */
export class AiOutputError extends Error {
  constructor(
    readonly reason: "refusal" | "truncated" | "invalid_output" | "not_configured",
    message: string,
  ) {
    super(message);
    this.name = "AiOutputError";
  }
}
