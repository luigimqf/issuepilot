// Embeddings (feature 006): adapter da Voyage com `fetch` simulado (sem rede), fake determinístico e fábrica.
import { describe, expect, it, vi } from "vitest";
import {
  createEmbedder,
  EmbeddingsUnavailableError,
  FAKE_EMBEDDINGS_MODEL,
  FakeEmbedder,
  VOYAGE_BATCH_SIZE,
  VoyageEmbedder,
} from "../src/embeddings/index.js";

type FetchCall = { url: string; init: RequestInit; body: Record<string, unknown> };

function fakeFetch(respond: (call: FetchCall) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetchFn = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(url), init, body: JSON.parse(String(init.body)) };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { fetch: fetchFn, calls };
}

/** Vetor do tamanho pedido: o índice, 0,5 e zeros. */
const vector = (index: number, dimensions: number) => [
  index,
  0.5,
  ...Array.from({ length: dimensions - 2 }, () => 0),
];

const ok = (inputs: unknown[], totalTokens: number, dimensions = 1024) =>
  new Response(
    JSON.stringify({
      object: "list",
      // Fora de ordem de propósito: o adapter ordena por `index`.
      data: inputs
        .map((_, index) => ({ object: "embedding", embedding: vector(index, dimensions), index }))
        .reverse(),
      model: "voyage-3.5",
      usage: { total_tokens: totalTokens },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

const cosine = (a: number[], b: number[]) => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! ** 2;
    nb += b[i]! ** 2;
  }
  return dot / Math.sqrt(na * nb);
};

describe("VoyageEmbedder", () => {
  it("manda modelo, dimensões e tipo de entrada, e devolve vetores na ordem com o consumo", async () => {
    const { fetch, calls } = fakeFetch((call) => ok(call.body.input as unknown[], 42));
    const embedder = new VoyageEmbedder({ apiKey: "chave", fetch });
    const result = await embedder.embed(["primeiro", "segundo"], "document");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.voyageai.com/v1/embeddings");
    expect(calls[0]!.init.method).toBe("POST");
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer chave");
    expect(calls[0]!.body).toEqual({
      input: ["primeiro", "segundo"],
      model: "voyage-3.5",
      input_type: "document",
      output_dimension: 1024,
    });
    expect(result.embeddings).toEqual([vector(0, 1024), vector(1, 1024)]);
    expect(result.usages).toEqual([
      { provider: "voyage", model: "voyage-3.5", inputTokens: 42, outputTokens: 0 },
    ]);
  });

  it("consulta usa input_type query; modelo e dimensões vêm das opções", async () => {
    const { fetch, calls } = fakeFetch((call) => ok(call.body.input as unknown[], 3, 512));
    const embedder = new VoyageEmbedder({ apiKey: "k", model: "voyage-4", dimensions: 512, fetch });
    await embedder.embed(["posso logar CPF?"], "query");
    expect(calls[0]!.body).toMatchObject({
      model: "voyage-4",
      input_type: "query",
      output_dimension: 512,
    });
  });

  it("divide em lotes e soma um consumo por lote", async () => {
    const { fetch, calls } = fakeFetch((call) => ok(call.body.input as unknown[], 10));
    const embedder = new VoyageEmbedder({ apiKey: "k", fetch });
    const texts = Array.from({ length: VOYAGE_BATCH_SIZE + 3 }, (_, i) => `texto ${i}`);
    const result = await embedder.embed(texts, "document");
    expect(calls.map((c) => (c.body.input as unknown[]).length)).toEqual([VOYAGE_BATCH_SIZE, 3]);
    expect(result.embeddings).toHaveLength(texts.length);
    expect(result.usages).toHaveLength(2);
  });

  it("lista vazia não chama a API", async () => {
    const { fetch, calls } = fakeFetch(() => ok([], 0));
    const result = await new VoyageEmbedder({ apiKey: "k", fetch }).embed([], "document");
    expect(result).toEqual({ embeddings: [], usages: [] });
    expect(calls).toHaveLength(0);
  });

  it("erro HTTP vira indisponibilidade, sem o texto enviado nem o corpo da resposta", async () => {
    const { fetch } = fakeFetch(
      () => new Response(JSON.stringify({ detail: "eco: segredo-do-cliente" }), { status: 429 }),
    );
    const embedder = new VoyageEmbedder({ apiKey: "k", fetch });
    const error = await embedder.embed(["segredo-do-cliente"], "document").catch((e) => e);
    expect(error).toBeInstanceOf(EmbeddingsUnavailableError);
    expect(error.message).not.toContain("segredo-do-cliente");
    expect(error.status).toBe(429);
    expect(error.usages).toEqual([]);
  });

  it("falha num lote posterior leva o consumo dos lotes já respondidos", async () => {
    let call = 0;
    const { fetch } = fakeFetch((c) =>
      ++call === 1 ? ok(c.body.input as unknown[], 10) : new Response("{}", { status: 500 }),
    );
    const texts = Array.from({ length: VOYAGE_BATCH_SIZE + 1 }, (_, i) => `texto ${i}`);
    const error = await new VoyageEmbedder({ apiKey: "k", fetch })
      .embed(texts, "document")
      .catch((e) => e);
    expect(error).toBeInstanceOf(EmbeddingsUnavailableError);
    expect(error.usages).toEqual([
      { provider: "voyage", model: "voyage-3.5", inputTokens: 10, outputTokens: 0 },
    ]);
  });

  it("falha de rede e tempo esgotado viram indisponibilidade", async () => {
    const network = new VoyageEmbedder({
      apiKey: "k",
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    expect(await network.embed(["x"], "query").catch((e) => e)).toBeInstanceOf(
      EmbeddingsUnavailableError,
    );

    const slow = new VoyageEmbedder({
      apiKey: "k",
      timeoutMs: 20,
      fetch: ((_url: unknown, init: RequestInit = {}) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
        })) as typeof fetch,
    });
    expect(await slow.embed(["x"], "query").catch((e) => e)).toBeInstanceOf(
      EmbeddingsUnavailableError,
    );
  });

  it("resposta fora do formato (quantidade ou dimensão errada) vira indisponibilidade", async () => {
    const { fetch } = fakeFetch(() => ok(["só um"], 5));
    const error = await new VoyageEmbedder({ apiKey: "k", fetch })
      .embed(["a", "b"], "document")
      .catch((e) => e);
    expect(error).toBeInstanceOf(EmbeddingsUnavailableError);

    // Vetores do tamanho errado (o banco recusaria o trecho): a resposta foi cobrada, o consumo vai no erro.
    const short = fakeFetch((call) => ok(call.body.input as unknown[], 7, 512));
    const wrongSize = await new VoyageEmbedder({ apiKey: "k", fetch: short.fetch })
      .embed(["a"], "document")
      .catch((e) => e);
    expect(wrongSize).toBeInstanceOf(EmbeddingsUnavailableError);
    expect(wrongSize.usages).toEqual([
      { provider: "voyage", model: "voyage-3.5", inputTokens: 7, outputTokens: 0 },
    ]);
  });

  it("sem chave, falha no primeiro uso com mensagem clara", async () => {
    const { fetch, calls } = fakeFetch(() => ok([], 0));
    const error = await new VoyageEmbedder({ fetch }).embed(["x"], "query").catch((e) => e);
    expect(error).toBeInstanceOf(EmbeddingsUnavailableError);
    expect(error.message).toContain("VOYAGE_API_KEY");
    expect(calls).toHaveLength(0);
  });
});

describe("FakeEmbedder", () => {
  const fake = new FakeEmbedder();

  it("é determinístico e tem 1024 dimensões", async () => {
    const a = await fake.embed(["Nenhum sistema pode logar CPF."], "document");
    const b = await fake.embed(["Nenhum sistema pode logar CPF."], "document");
    expect(a.embeddings).toEqual(b.embeddings);
    expect(a.embeddings[0]).toHaveLength(1024);
    expect(a.usages).toEqual([
      { provider: "fake", model: FAKE_EMBEDDINGS_MODEL, inputTokens: 8, outputTokens: 0 },
    ]);
  });

  it("textos com palavras em comum ficam mais próximos, sem diferenciar maiúsculas e acentos", async () => {
    const { embeddings } = await fake.embed(
      [
        "posso logar CPF?",
        "Nenhum sistema pode logar CPF, e-mail ou telefone de clientes.",
        "Toda listagem usa paginação por cursor.",
        "POSSO LOGAR cpf",
      ],
      "document",
    );
    const [query, lgpd, api, shouting] = embeddings as [number[], number[], number[], number[]];
    expect(cosine(query, lgpd)).toBeGreaterThan(cosine(query, api));
    expect(cosine(query, lgpd)).toBeGreaterThan(0.2);
    expect(cosine(query, shouting)).toBeCloseTo(1, 5);
  });

  it("texto sem palavras devolve um vetor válido (não nulo)", async () => {
    const { embeddings } = await fake.embed(["?!"], "query");
    expect(embeddings[0]!.some((value) => value !== 0)).toBe(true);
  });

  it("registra as chamadas e falha quando programado", async () => {
    const programmed = new FakeEmbedder();
    programmed.failNext(new EmbeddingsUnavailableError("fora do ar"));
    await expect(programmed.embed(["x"], "query")).rejects.toBeInstanceOf(
      EmbeddingsUnavailableError,
    );
    await programmed.embed(["y"], "document");
    expect(programmed.calls).toEqual([
      { texts: ["x"], inputType: "query" },
      { texts: ["y"], inputType: "document" },
    ]);
  });

  it("com atraso configurado, espera só nos embeddings de documento (ingestão)", async () => {
    // Relógio simulado: sem depender da carga da máquina do CI.
    vi.useFakeTimers();
    try {
      const slow = new FakeEmbedder({ documentDelayMs: 120 });
      // A consulta responde sem o relógio andar.
      await expect(slow.embed(["consulta"], "query")).resolves.toMatchObject({
        embeddings: [expect.any(Array)],
      });

      let answered = false;
      const document = slow.embed(["trecho"], "document").then((result) => {
        answered = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(119);
      expect(answered).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const { embeddings } = await document;
      expect(answered).toBe(true);
      expect(embeddings).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createEmbedder", () => {
  it("padrão: Voyage", () => {
    expect(createEmbedder({})).toBeInstanceOf(VoyageEmbedder);
    expect(createEmbedder({ EMBEDDINGS_PROVIDER: "voyage" })).toBeInstanceOf(VoyageEmbedder);
  });

  it("fake só com NODE_ENV=test", () => {
    expect(createEmbedder({ EMBEDDINGS_PROVIDER: "fake", NODE_ENV: "test" })).toBeInstanceOf(
      FakeEmbedder,
    );
    expect(() => createEmbedder({ EMBEDDINGS_PROVIDER: "fake", NODE_ENV: "production" })).toThrow(
      "EMBEDDINGS_PROVIDER=fake só é aceito com NODE_ENV=test.",
    );
    expect(() => createEmbedder({ EMBEDDINGS_PROVIDER: "fake" })).toThrow();
  });

  it("EMBEDDINGS_FAKE_DELAY_MS atrasa a ingestão do fake; valor inválido impede a subida", async () => {
    const env = { EMBEDDINGS_PROVIDER: "fake", NODE_ENV: "test" };
    const slow = createEmbedder({ ...env, EMBEDDINGS_FAKE_DELAY_MS: "120" });
    const started = Date.now();
    await slow.embed(["trecho"], "document");
    expect(Date.now() - started).toBeGreaterThanOrEqual(110);
    expect(() => createEmbedder({ ...env, EMBEDDINGS_FAKE_DELAY_MS: "-1" })).toThrow(
      "EMBEDDINGS_FAKE_DELAY_MS",
    );
    expect(() => createEmbedder({ ...env, EMBEDDINGS_FAKE_DELAY_MS: "abc" })).toThrow(
      "EMBEDDINGS_FAKE_DELAY_MS",
    );
  });

  it("provedor desconhecido e dimensão diferente de 1024 são recusados", () => {
    expect(() => createEmbedder({ EMBEDDINGS_PROVIDER: "openai" })).toThrow("EMBEDDINGS_PROVIDER");
    expect(() => createEmbedder({ EMBEDDINGS_DIMENSIONS: "512" })).toThrow("EMBEDDINGS_DIMENSIONS");
    expect(createEmbedder({ EMBEDDINGS_DIMENSIONS: "1024" })).toBeInstanceOf(VoyageEmbedder);
  });
});
