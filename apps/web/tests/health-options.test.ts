// Resumo da tela Saúde da configuração (spec 008 › Textos das telas).
import type { HealthCheck } from "@issue-pilot/contracts";
import { describe, expect, it } from "vitest";
import { summarize } from "../app/(console)/inicio/health-options";

const PROJECT = "0193a1b2-0000-7000-8000-000000000001";

const check = (status: HealthCheck["status"], blocking: boolean): HealthCheck => ({
  key: blocking ? "claude_md.present" : "issue_templates.types",
  group: blocking ? "claude_md" : "issue_templates",
  title: "Item",
  status,
  blocking,
  priority: 10,
  message: "Item",
  nextStep: null,
  resolveUrl: null,
  repositoryId: null,
  repositoryFullName: null,
});

const missing = check("missing", true);
const warning = check("warning", false);
const ok = check("ok", false);

describe("summarize", () => {
  it("com bloqueantes no projeto, cita bloqueantes e avisos", () => {
    expect(summarize([missing, missing, warning, warning, warning], PROJECT)).toEqual({
      tone: "missing",
      text: "Há 2 pendências bloqueantes e 3 avisos. Enquanto houver pendência bloqueante, a pipeline não roda neste projeto.",
    });
  });

  it("com bloqueantes e zero avisos, mantém o texto da spec", () => {
    expect(summarize([missing, ok], PROJECT).text).toBe(
      "Há 1 pendência bloqueante e 0 avisos. Enquanto houver pendência bloqueante, a pipeline não roda neste projeto.",
    );
    expect(summarize([missing], null).text).toBe(
      "Há 1 pendência bloqueante e 0 avisos. Escolha um projeto para ver também o CLAUDE.md e o perfil dos repositórios dele.",
    );
  });

  it("com bloqueantes só na empresa", () => {
    expect(summarize([missing, warning], null).text).toBe(
      "Há 1 pendência bloqueante e 1 aviso. Escolha um projeto para ver também o CLAUDE.md e o perfil dos repositórios dele.",
    );
  });

  it("só com avisos", () => {
    expect(summarize([warning, ok], PROJECT)).toEqual({
      tone: "warning",
      text: "Nenhuma pendência bloqueante. Há 1 aviso para revisar.",
    });
  });

  it("tudo ok, no projeto e só na empresa", () => {
    expect(summarize([ok], PROJECT)).toEqual({
      tone: "ok",
      text: "Tudo certo com a configuração deste projeto.",
    });
    expect(summarize([ok], null).text).toBe(
      "Tudo certo com a configuração da empresa. Escolha um projeto para ver também o CLAUDE.md e o perfil dos repositórios dele.",
    );
  });
});
