// Adapter da Claude API com cliente simulado: nenhum teste chama a rede.
import { describe, expect, it } from "vitest";
import {
  AiOutputError,
  AnthropicRuleConsistencyJudge,
  createAiClients,
  DEFAULT_ANTHROPIC_MODEL,
  RULE_CONSISTENCY_SYSTEM_PROMPT,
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

type ParseParams = Parameters<AnthropicMessagesClient["messages"]["parse"]>[0];

interface StubResponse {
  parsed_output?: unknown;
  stop_reason?: string;
  usage?: Record<string, number | null>;
}

/** Cliente simulado: guarda os parâmetros e devolve a resposta programada. */
function stubClient(response: StubResponse) {
  const requests: ParseParams[] = [];
  const client = {
    messages: {
      parse: async (params: ParseParams) => {
        requests.push(params);
        return {
          stop_reason: "end_turn",
          usage: { input_tokens: 100, output_tokens: 20 },
          ...response,
        };
      },
    },
  } as unknown as AnthropicMessagesClient;
  return { client, requests };
}

const judgeWith = (response: StubResponse, model?: string) => {
  const stub = stubClient(response);
  return { judge: new AnthropicRuleConsistencyJudge({ client: stub.client, model }), ...stub };
};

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
  it("interpreta a saída estruturada e devolve os conflitos e o consumo", async () => {
    const { judge } = judgeWith(
      {
        parsed_output: {
          conflicts: [
            { rule_version_id: "v-cpf", explanation: "  Uma exige o CPF; a outra proíbe. " },
          ],
        },
        usage: {
          input_tokens: 300,
          cache_creation_input_tokens: 50,
          cache_read_input_tokens: 25,
          output_tokens: 40,
        },
      },
      "modelo-do-ambiente",
    );
    const verdict = await judge.judge({ subject: SUBJECT, candidates: CANDIDATES });
    expect(verdict.conflicts).toEqual([
      { ruleVersionId: "v-cpf", explanation: "Uma exige o CPF; a outra proíbe." },
    ]);
    expect(verdict.usage).toEqual({
      provider: "anthropic",
      model: "modelo-do-ambiente",
      inputTokens: 375,
      outputTokens: 40,
    });
  });

  it("manda o modelo do ambiente, o prompt de sistema fixo e as regras só na mensagem do usuário", async () => {
    const { judge, requests } = judgeWith(
      { parsed_output: { conflicts: [] } },
      "modelo-do-ambiente",
    );
    await judge.judge({ subject: SUBJECT, candidates: CANDIDATES });
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.model).toBe("modelo-do-ambiente");
    expect(request.system).toBe(RULE_CONSISTENCY_SYSTEM_PROMPT);
    expect(request.output_config?.format).toBeDefined();
    expect(request.messages).toHaveLength(1);
    const content = request.messages[0]!.content as string;
    expect(request.messages[0]!.role).toBe("user");
    expect(content).toContain(SUBJECT.title);
    expect(content).toContain("v-cpf");
    expect(JSON.stringify(request.system)).not.toContain(SUBJECT.title);
  });

  it("sem ANTHROPIC_MODEL usa o modelo padrão", async () => {
    const { judge, requests } = judgeWith({ parsed_output: { conflicts: [] } });
    await judge.judge({ subject: SUBJECT, candidates: CANDIDATES });
    expect(requests[0]!.model).toBe(DEFAULT_ANTHROPIC_MODEL);
  });

  it("sem candidatas não chama o modelo", async () => {
    const { judge, requests } = judgeWith({ parsed_output: { conflicts: [] } });
    const verdict = await judge.judge({ subject: SUBJECT, candidates: [] });
    expect(requests).toHaveLength(0);
    expect(verdict).toMatchObject({ conflicts: [], usage: { inputTokens: 0, outputTokens: 0 } });
  });

  it("recusa ruleVersionId que não estava entre as candidatas", async () => {
    const { judge } = judgeWith({
      parsed_output: { conflicts: [{ rule_version_id: "v-inventada", explanation: "x" }] },
    });
    const error = await failure(judge.judge({ subject: SUBJECT, candidates: CANDIDATES }));
    expect(error.reason).toBe("invalid_output");
  });

  it("recusa a própria regra em análise e candidata repetida", async () => {
    const own = judgeWith({
      parsed_output: { conflicts: [{ rule_version_id: "v-subject", explanation: "x" }] },
    });
    expect(
      (await failure(own.judge.judge({ subject: SUBJECT, candidates: CANDIDATES }))).reason,
    ).toBe("invalid_output");
    const twice = judgeWith({
      parsed_output: {
        conflicts: [
          { rule_version_id: "v-cpf", explanation: "x" },
          { rule_version_id: "v-cpf", explanation: "y" },
        ],
      },
    });
    expect(
      (await failure(twice.judge.judge({ subject: SUBJECT, candidates: CANDIDATES }))).reason,
    ).toBe("invalid_output");
  });

  it("saída fora do formato vira erro, sem achado", async () => {
    const { judge } = judgeWith({ parsed_output: null });
    const error = await failure(judge.judge({ subject: SUBJECT, candidates: CANDIDATES }));
    expect(error.reason).toBe("invalid_output");
  });

  it("recusa do modelo e corte por tamanho viram erro", async () => {
    const refused = judgeWith({ stop_reason: "refusal", parsed_output: null });
    expect(
      (await failure(refused.judge.judge({ subject: SUBJECT, candidates: CANDIDATES }))).reason,
    ).toBe("refusal");
    const truncated = judgeWith({ stop_reason: "max_tokens", parsed_output: null });
    expect(
      (await failure(truncated.judge.judge({ subject: SUBJECT, candidates: CANDIDATES }))).reason,
    ).toBe("truncated");
  });

  it("a mensagem do erro não leva o texto das regras", async () => {
    const { judge } = judgeWith({ parsed_output: null });
    const error = await failure(judge.judge({ subject: SUBJECT, candidates: CANDIDATES }));
    expect(error.message).not.toContain(SUBJECT.title);
  });

  it("sem ANTHROPIC_API_KEY no modo real, erro claro no primeiro uso (não na criação)", async () => {
    const clients = createAiClients({ NODE_ENV: "production" });
    const error = await failure(
      clients.ruleConsistency.judge({ subject: SUBJECT, candidates: CANDIDATES }),
    );
    expect(error.reason).toBe("not_configured");
    expect(error.message).toContain("ANTHROPIC_API_KEY");
  });
});
