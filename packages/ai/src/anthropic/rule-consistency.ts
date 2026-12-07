// Adapter da Claude API para o juiz de consistência (ADR-0007). Único lugar do monorepo que importa o SDK
// da Anthropic. Saída estruturada: o modelo devolve JSON no schema abaixo, validado pelo SDK.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type {
  RuleConsistencyInput,
  RuleConsistencyJudge,
  RuleConsistencyVerdict,
} from "../consistency/judge.js";
import {
  buildRuleConsistencyMessage,
  RULE_CONSISTENCY_SYSTEM_PROMPT,
} from "../consistency/prompt.v1.js";
import { AiOutputError } from "../usage.js";

export const ANTHROPIC_PROVIDER = "anthropic";
/** Usado quando `ANTHROPIC_MODEL` não está definido (o .env.example define o modelo do ambiente). */
export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

const verdictSchema = z.object({
  conflicts: z.array(
    z.object({
      rule_version_id: z.string(),
      explanation: z.string(),
    }),
  ),
});

/** O que o adapter usa do SDK (os testes passam um cliente simulado, sem rede). */
export type AnthropicMessagesClient = { messages: Pick<Anthropic["messages"], "parse"> };

export interface AnthropicRuleConsistencyOptions {
  /** Cliente pronto (testes). Sem ele, o cliente é criado no primeiro uso com `apiKey`. */
  client?: AnthropicMessagesClient;
  apiKey?: string;
  model?: string;
}

export class AnthropicRuleConsistencyJudge implements RuleConsistencyJudge {
  private client: AnthropicMessagesClient | null;
  private readonly apiKey: string | undefined;
  private readonly model: string;

  constructor(options: AnthropicRuleConsistencyOptions = {}) {
    this.client = options.client ?? null;
    this.apiKey = options.apiKey || undefined;
    this.model = options.model || DEFAULT_ANTHROPIC_MODEL;
  }

  /** A chave só é exigida no primeiro uso: o worker sobe sem ela e só a checagem falha. */
  private getClient(): AnthropicMessagesClient {
    if (this.client) return this.client;
    if (!this.apiKey) {
      throw new AiOutputError(
        "not_configured",
        "Variável ANTHROPIC_API_KEY não definida (veja .env.example).",
      );
    }
    this.client = new Anthropic({ apiKey: this.apiKey });
    return this.client;
  }

  async judge(input: RuleConsistencyInput): Promise<RuleConsistencyVerdict> {
    const usage = (inputTokens: number, outputTokens: number) => ({
      provider: ANTHROPIC_PROVIDER,
      model: this.model,
      inputTokens,
      outputTokens,
    });
    if (input.candidates.length === 0) return { conflicts: [], usage: usage(0, 0) };

    const { text } = buildRuleConsistencyMessage(input);
    const response = await this.getClient().messages.parse({
      model: this.model,
      max_tokens: 16000,
      system: RULE_CONSISTENCY_SYSTEM_PROMPT,
      messages: [{ role: "user", content: text }],
      output_config: { format: zodOutputFormat(verdictSchema) },
    });

    if (response.stop_reason === "refusal") {
      throw new AiOutputError("refusal", "O modelo recusou a checagem de consistência.");
    }
    if (response.stop_reason === "max_tokens") {
      throw new AiOutputError("truncated", "A resposta do modelo foi cortada por tamanho.");
    }
    const parsed = response.parsed_output;
    if (!parsed) {
      throw new AiOutputError(
        "invalid_output",
        "A resposta do modelo veio fora do formato esperado.",
      );
    }

    // O modelo só pode citar versões que estavam entre as candidatas.
    const known = new Set(input.candidates.map((candidate) => candidate.ruleVersionId));
    const seen = new Set<string>();
    const conflicts = parsed.conflicts.map((conflict) => {
      if (!known.has(conflict.rule_version_id) || seen.has(conflict.rule_version_id)) {
        throw new AiOutputError(
          "invalid_output",
          "O modelo citou uma regra que não estava entre as candidatas, ou a repetiu.",
        );
      }
      seen.add(conflict.rule_version_id);
      return { ruleVersionId: conflict.rule_version_id, explanation: conflict.explanation.trim() };
    });

    const u = response.usage;
    return {
      conflicts,
      usage: usage(
        u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
        u.output_tokens,
      ),
    };
  }
}
