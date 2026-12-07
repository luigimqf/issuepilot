// Adapter da Claude API com cliente simulado: nenhum teste chama a rede. O cliente devolve a mensagem crua
// (como o SDK), então a leitura do JSON e a conferência do `stop_reason` exercitam o código de verdade.
import { describe, expect, it } from "vitest";
import {
  AiOutputError,
  AnthropicRuleConsistencyJudge,
  createAiClients,
  DEFAULT_ANTHROPIC_MODEL,
  RULE_CONSISTENCY_EFFORT,
  RULE_CONSISTENCY_EXPLANATION_MAX,
  RULE_CONSISTENCY_SYSTEM_PROMPT,
  SERVER_SIDE_FALLBACK_BETA,
  type AnthropicMessagesClient,
  type RuleForJudgment,
} from "../src/index.js";

const rule = (id: string, title: string): RuleForJudgment => ({
  ruleVersionId: id,
  title,
  description: `Descrição de ${title}.`,
  category: "compliance",
  severity: "blocker",
});

const SUBJECT = rule("v-subject", "Nunca registrar dados pessoais em logs");
const CANDIDATES = [
  rule("v-cpf", "Logs devem incluir o CPF para rastreio"),
  rule("v-other", "Outra"),
];

type CreateParams = Parameters<AnthropicMessagesClient["beta"]["messages"]["create"]>[0];

interface StubResponse {
  /** Texto devolvido pelo modelo (o JSON da saída estruturada). */
  text?: string;
  stop_reason?: string;
  model?: string;
  usage?: Record<string, unknown>;
}

const json = (value: unknown) => JSON.stringify(value);

/** Cliente simulado: guarda os parâmetros e devolve a resposta programada. */
function stubClient(response: StubResponse) {
  const requests: CreateParams[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: CreateParams) => {
          requests.push(params);
          return {
            model: response.model ?? params.model,
            stop_reason: response.stop_reason ?? "end_turn",
            content: response.text === undefined ? [] : [{ type: "text", text: response.text }],
            usage: response.usage ?? { input_tokens: 100, output_tokens: 20, iterations: null },
          };
        },
      },
    },
  } as unknown as AnthropicMessagesClient;
  return { client, requests };
}

const judgeWith = (response: StubResponse, model?: string) => {
  const stub = stubClient(response);
  return { judge: new AnthropicRuleConsistencyJudge({ client: stub.client, model }), ...stub };
};

const judgeIt = (judge: AnthropicRuleConsistencyJudge) =>
  judge.judge({ subject: SUBJECT, candidates: CANDIDATES });

async function failure(promise: Promise<unknown>): Promise<AiOutputError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AiOutputError);
    return error as AiOutputError;
  }
  throw new Error("era esperado um AiOutputError");
}

describe("AnthropicRuleConsistencyJudge", () => {
  it("lê a saída estruturada pela chave da candidata e devolve os conflitos e o consumo", async () => {
    const { judge } = judgeWith(
      {
        text: json({
          conflicts: [{ candidate: "c1", explanation: "  Uma exige o CPF; a outra proíbe. " }],
        }),
        usage: {
          input_tokens: 300,
          cache_creation_input_tokens: 50,
          cache_read_input_tokens: 25,
          output_tokens: 40,
          iterations: null,
        },
      },
      "modelo-do-ambiente",
    );
    const verdict = await judgeIt(judge);
    expect(verdict.conflicts).toEqual([
      { ruleVersionId: "v-cpf", explanation: "Uma exige o CPF; a outra proíbe." },
    ]);
    expect(verdict.usages).toEqual([
      { provider: "anthropic", model: "modelo-do-ambiente", inputTokens: 375, outputTokens: 40 },
    ]);
  });

  it("manda o modelo do ambiente, fallback no servidor, esforço explícito e as regras só na mensagem do usuário", async () => {
    const { judge, requests } = judgeWith({ text: json({ conflicts: [] }) }, "modelo-do-ambiente");
    await judgeIt(judge);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.model).toBe("modelo-do-ambiente");
    expect(request.betas).toEqual([SERVER_SIDE_FALLBACK_BETA]);
    expect(request.fallbacks).toBe("default");
    expect(request.output_config?.effort).toBe(RULE_CONSISTENCY_EFFORT);
    expect(request.system).toBe(RULE_CONSISTENCY_SYSTEM_PROMPT);
    expect(request.messages).toHaveLength(1);
    expect(request.messages[0]!.role).toBe("user");
    const content = request.messages[0]!.content as string;
    expect(content).toContain(SUBJECT.title);
    expect(JSON.stringify(request.system)).not.toContain(SUBJECT.title);
  });

  it("a saída estruturada só aceita as chaves das candidatas enviadas, nunca os ids das versões", async () => {
    const { judge, requests } = judgeWith({ text: json({ conflicts: [] }) });
    await judgeIt(judge);
    const request = requests[0]!;
    const schema = JSON.stringify(request.output_config?.format?.schema);
    expect(schema).toContain('"c1"');
    expect(schema).toContain('"c2"');
    expect(schema).not.toContain("v-cpf");
    // O formato vai como JSON puro (sem a função `parse` do helper do SDK).
    expect(Object.keys(request.output_config?.format ?? {}).sort()).toEqual(["schema", "type"]);
    expect(request.messages[0]!.content as string).not.toContain("v-cpf");
  });

  it("sem ANTHROPIC_MODEL usa o modelo padrão, o mesmo do .env.example", async () => {
    const { judge, requests } = judgeWith({ text: json({ conflicts: [] }) });
    await judgeIt(judge);
    expect(requests[0]!.model).toBe(DEFAULT_ANTHROPIC_MODEL);
    expect(DEFAULT_ANTHROPIC_MODEL).toBe("claude-sonnet-5-5");
  });

  it("sem candidatas não chama o modelo nem gera consumo", async () => {
    const { judge, requests } = judgeWith({ text: json({ conflicts: [] }) });
    const verdict = await judge.judge({ subject: SUBJECT, candidates: [] });
    expect(requests).toHaveLength(0);
    expect(verdict).toEqual({ conflicts: [], usages: [] });
  });

  it("com fallback, uma linha de consumo por modelo que respondeu", async () => {
    const { judge } = judgeWith({
      text: json({ conflicts: [] }),
      model: "claude-sonnet-5",
      usage: {
        input_tokens: 90,
        output_tokens: 10,
        iterations: [
          {
            type: "message",
            model: "claude-sonnet-5-5",
            input_tokens: 80,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 0,
          },
          {
            type: "fallback_message",
            model: "claude-sonnet-5",
            input_tokens: 90,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 5,
            output_tokens: 10,
          },
        ],
      },
    });
    const verdict = await judgeIt(judge);
    expect(verdict.usages).toEqual([
      { provider: "anthropic", model: "claude-sonnet-5-5", inputTokens: 80, outputTokens: 0 },
      { provider: "anthropic", model: "claude-sonnet-5", inputTokens: 95, outputTokens: 10 },
    ]);
  });

  it("chave fora da lista, candidata repetida ou explicação vazia viram erro, com o consumo da resposta", async () => {
    for (const conflicts of [
      [{ candidate: "c9", explanation: "x" }],
      [{ candidate: "v-cpf", explanation: "x" }],
      [
        { candidate: "c1", explanation: "x" },
        { candidate: "c1", explanation: "y" },
      ],
      [{ candidate: "c1", explanation: "   " }],
    ]) {
      const { judge } = judgeWith({ text: json({ conflicts }) });
      const error = await failure(judgeIt(judge));
      expect(error.reason).toBe("invalid_output");
      expect(error.billed).toBe(true);
      expect(error.usages).toEqual([
        {
          provider: "anthropic",
          model: DEFAULT_ANTHROPIC_MODEL,
          inputTokens: 100,
          outputTokens: 20,
        },
      ]);
    }
  });

  it("texto que não é JSON vira erro com mensagem fixa, sem a saída do modelo", async () => {
    const { judge } = judgeWith({
      text: `{"conflicts": [{"candidate": "c1", "explanation": "${SUBJECT.title}`,
    });
    const error = await failure(judgeIt(judge));
    expect(error.reason).toBe("invalid_output");
    expect(error.message).not.toContain(SUBJECT.title);
    expect(error.usages).toHaveLength(1);
  });

  it("recusa e corte por tamanho viram erro antes de ler o JSON, com o consumo", async () => {
    // Recusa com texto livre e corte com JSON pela metade: nenhum dos dois chega ao parse.
    const refused = judgeWith({ stop_reason: "refusal", text: "Não posso ajudar com isso." });
    const refusal = await failure(judgeIt(refused.judge));
    expect(refusal.reason).toBe("refusal");
    expect(refusal.usages).toHaveLength(1);
    const truncated = judgeWith({ stop_reason: "max_tokens", text: '{"conflicts": [{"cand' });
    const cut = await failure(judgeIt(truncated.judge));
    expect(cut.reason).toBe("truncated");
    expect(cut.usages).toHaveLength(1);
    const window = judgeWith({ stop_reason: "model_context_window_exceeded", text: "" });
    expect((await failure(judgeIt(window.judge))).reason).toBe("truncated");
  });

  it("explicação longa demais é cortada no limite", async () => {
    const { judge } = judgeWith({
      text: json({ conflicts: [{ candidate: "c2", explanation: "a".repeat(5000) }] }),
    });
    const [conflict] = (await judgeIt(judge)).conflicts;
    expect(conflict!.ruleVersionId).toBe("v-other");
    expect(conflict!.explanation).toHaveLength(RULE_CONSISTENCY_EXPLANATION_MAX);
    expect(conflict!.explanation.endsWith("…")).toBe(true);
  });

  it("sem ANTHROPIC_API_KEY no modo real, erro claro no primeiro uso (não na criação) e sem consumo", async () => {
    const clients = createAiClients({ NODE_ENV: "production" });
    const error = await failure(
      clients.ruleConsistency.judge({ subject: SUBJECT, candidates: CANDIDATES }),
    );
    expect(error.reason).toBe("not_configured");
    expect(error.billed).toBe(false);
    expect(error.usages).toEqual([]);
    expect(error.message).toContain("ANTHROPIC_API_KEY");
  });
});
