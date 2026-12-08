import { KNOWLEDGE_MAX_FILE_BYTES, KNOWLEDGE_MESSAGES } from "@issue-pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  checkKnowledgeFile,
  DEFAULT_FILTERS,
  documentCount,
  documentsApiQuery,
  formatBytes,
  inUseNotice,
  KNOWLEDGE_TEXTS,
  isBusy,
  knowledgeHref,
  parseFilters,
  restrictedNotice,
  scopeLabel,
  sendKnowledgeFile,
  UPLOAD_PATH,
} from "../app/(console)/base-de-conhecimento/knowledge-options";

const PROJECT = "0193a1b2-0000-7000-8000-000000000001";

describe("validação do arquivo no cliente (formato e tamanho)", () => {
  it("aceita PDF e Markdown, sem diferenciar maiúsculas", () => {
    expect(checkKnowledgeFile({ name: "politica-lgpd.pdf", size: 1200 })).toBeNull();
    expect(checkKnowledgeFile({ name: "GUIA.MD", size: 10 })).toBeNull();
    expect(checkKnowledgeFile({ name: "notas.markdown", size: 10 })).toBeNull();
    expect(checkKnowledgeFile({ name: "Relatório.v2.PDF", size: 10 })).toBeNull();
  });

  it("recusa outros formatos com o texto da spec", () => {
    for (const name of ["planilha.xlsx", "texto.txt", "pdf", "arquivo.pdf.exe", ".md.docx"]) {
      expect(checkKnowledgeFile({ name, size: 10 }), name).toBe(
        KNOWLEDGE_MESSAGES.unsupportedFormat,
      );
    }
  });

  it("aceita exatamente 20 MB e recusa um byte a mais", () => {
    expect(checkKnowledgeFile({ name: "a.pdf", size: KNOWLEDGE_MAX_FILE_BYTES })).toBeNull();
    expect(checkKnowledgeFile({ name: "a.pdf", size: KNOWLEDGE_MAX_FILE_BYTES + 1 })).toBe(
      KNOWLEDGE_MESSAGES.tooLarge,
    );
  });

  it("o formato é conferido antes do tamanho", () => {
    expect(checkKnowledgeFile({ name: "video.mp4", size: KNOWLEDGE_MAX_FILE_BYTES * 3 })).toBe(
      KNOWLEDGE_MESSAGES.unsupportedFormat,
    );
  });
});

describe("tamanho por extenso", () => {
  it("bytes, KB e MB com vírgula decimal", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(84 * 1024)).toBe("84 KB");
    expect(formatBytes(12_100)).toBe("12 KB");
    expect(formatBytes(1.2 * 1024 * 1024)).toBe("1,2 MB");
    expect(formatBytes(20 * 1024 * 1024)).toBe("20 MB");
  });
});

describe("filtros da tela na query", () => {
  it("sem query, o padrão", () => {
    expect(parseFilters({})).toEqual(DEFAULT_FILTERS);
    expect(knowledgeHref(DEFAULT_FILTERS)).toBe("/base-de-conhecimento");
  });

  it("lê status, tipo, escopo e página; valor desconhecido cai no padrão", () => {
    expect(parseFilters({ status: "failed", tipo: "adr", escopo: "empresa", pagina: "3" })).toEqual(
      { status: "failed", docType: "adr", scope: "empresa", page: 3 },
    );
    expect(parseFilters({ escopo: PROJECT })).toMatchObject({ scope: PROJECT });
    expect(parseFilters({ status: "x", tipo: "y", escopo: "nao-e-uuid", pagina: "-1" })).toEqual(
      DEFAULT_FILTERS,
    );
    expect(parseFilters({ status: ["failed", "indexed"] })).toEqual(DEFAULT_FILTERS);
  });

  it("o endereço leva só o que sai do padrão e volta igual", () => {
    const filters = { status: "indexed", docType: "glossary", scope: PROJECT, page: 2 } as const;
    const href = knowledgeHref(filters);
    expect(href).toBe(
      `/base-de-conhecimento?status=indexed&tipo=glossary&escopo=${PROJECT}&pagina=2`,
    );
    const query = Object.fromEntries(new URLSearchParams(href.split("?")[1]));
    expect(parseFilters(query)).toEqual(filters);
  });

  it("query da API: empresa vira scopeType, projeto vira projectId", () => {
    expect(documentsApiQuery(DEFAULT_FILTERS)).toBe("page=1&pageSize=20");
    expect(documentsApiQuery({ status: "failed", docType: "adr", scope: "empresa", page: 2 })).toBe(
      "page=2&pageSize=20&ingestionStatus=failed&docType=adr&scopeType=tenant",
    );
    expect(documentsApiQuery({ ...DEFAULT_FILTERS, scope: PROJECT })).toBe(
      `page=1&pageSize=20&projectId=${PROJECT}`,
    );
  });
});

describe("textos calculados", () => {
  it("escopo por extenso", () => {
    expect(scopeLabel({ scopeType: "tenant", scopeName: null })).toBe("Toda a empresa");
    expect(scopeLabel({ scopeType: "project", scopeName: "Pagamentos" })).toBe(
      "Projeto Pagamentos",
    );
    expect(scopeLabel({ scopeType: "repository", scopeName: "acme/payments" })).toBe(
      "Repositório acme/payments",
    );
  });

  it("contagem de documentos", () => {
    expect(documentCount(1)).toBe("1 documento");
    expect(documentCount(4)).toBe("4 documentos");
  });

  it("status em andamento pede atualização automática", () => {
    expect(isBusy("pending")).toBe(true);
    expect(isBusy("processing")).toBe(true);
    expect(isBusy("indexed")).toBe(false);
    expect(isBusy("failed")).toBe(false);
  });

  it("versão que continua na busca enquanto a nova não é indexada", () => {
    const doc = { currentVersion: 2, indexedVersion: 1 };
    expect(inUseNotice(doc, "processing")).toBe(
      "A versão 1 continua respondendo às buscas até a versão 2 ser indexada.",
    );
    expect(inUseNotice(doc, "pending")).toBe(
      "A versão 1 continua respondendo às buscas até a versão 2 ser indexada.",
    );
    expect(inUseNotice({ currentVersion: 3, indexedVersion: 2 }, "failed")).toBe(
      "A versão 2 continua respondendo às buscas.",
    );
    // Sem versão indexada, ou com a atual já indexada, não há aviso.
    expect(inUseNotice({ currentVersion: 1, indexedVersion: null }, "failed")).toBeNull();
    expect(inUseNotice({ currentVersion: 2, indexedVersion: 2 }, "indexed")).toBeNull();
  });

  it("aviso de quem envia só em alguns projetos", () => {
    expect(restrictedNotice(["Pagamentos"])).toBe(
      "Você envia documentos do projeto Pagamentos e dos repositórios dele. Os documentos da empresa aparecem só para leitura.",
    );
    expect(restrictedNotice(["Pagamentos", "CRM"])).toBe(
      "Você envia documentos dos projetos Pagamentos e CRM e dos repositórios deles. Os documentos da empresa aparecem só para leitura.",
    );
  });
});

describe("envio do arquivo ao Route Handler", () => {
  const DOCUMENT = "0193a1b2-0000-7000-8000-000000000002";
  const UNEXPECTED = "Erro inesperado. Tente de novo em instantes.";
  const form = () => new FormData();

  it("documento novo e nova versão vão ao Route Handler; o erro da API volta como veio", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      return Response.json(
        { code: "UNSUPPORTED_MEDIA_TYPE", message: KNOWLEDGE_MESSAGES.unsupportedFormat },
        { status: 415 },
      );
    }) as unknown as typeof fetch;
    expect(await sendKnowledgeFile(form(), undefined, fetchFn)).toEqual({
      ok: false,
      status: 415,
      error: { code: "UNSUPPORTED_MEDIA_TYPE", message: KNOWLEDGE_MESSAGES.unsupportedFormat },
    });
    await sendKnowledgeFile(form(), DOCUMENT, fetchFn);
    expect(calls).toEqual([UPLOAD_PATH, `${UPLOAD_PATH}?documentId=${DOCUMENT}`]);
  });

  it("sem resposta legível ou sem rede, o texto da spec para a falha inesperada", async () => {
    const html = (async () =>
      new Response("<html>502</html>", { status: 502 })) as unknown as typeof fetch;
    const offline = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await sendKnowledgeFile(form(), undefined, html)).toEqual({
      ok: false,
      status: 502,
      error: { code: "INTERNAL_ERROR", message: UNEXPECTED },
    });
    expect(await sendKnowledgeFile(form(), undefined, offline)).toEqual({
      ok: false,
      status: 0,
      error: { code: "INTERNAL_ERROR", message: UNEXPECTED },
    });
    expect(KNOWLEDGE_TEXTS.uploadFailed).toBe(UNEXPECTED);
  });

  it("envio aceito", async () => {
    const accepted = (async () => Response.json({}, { status: 202 })) as unknown as typeof fetch;
    expect(await sendKnowledgeFile(form(), undefined, accepted)).toEqual({ ok: true });
  });
});
