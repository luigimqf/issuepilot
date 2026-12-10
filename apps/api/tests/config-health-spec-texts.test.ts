// Textos das checagens × a tabela aprovada na spec 008 ("Textos das checagens"): título, mensagem e próximo
// passo de cada item do servidor são conferidos literalmente. Mudou um texto? Mude a spec antes.
// Fica na API porque lê o arquivo da spec: os testes do domínio também não fazem I/O (regra de lint).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateConfigHealth,
  HEALTH_CHECK_CATALOG,
  LOCAL_HEALTH_CHECK_KEYS,
  type HealthSnapshot,
  type RepositoryHealthSnapshot,
} from "@issue-pilot/domain";

const SPEC = resolve(import.meta.dirname, "../../../specs/features/008-saude-configuracao/spec.md");

interface SpecRow {
  key: string;
  title: string;
  message: string;
  nextStep: string | null;
}

/** Linhas da tabela "Textos das checagens" da spec. */
function specRows(): SpecRow[] {
  const text = readFileSync(SPEC, "utf8");
  const start = text.indexOf("### Textos das checagens");
  expect(start, "seção da spec").toBeGreaterThan(0);
  const rows: SpecRow[] = [];
  for (const line of text.slice(start).split(/\r?\n/).slice(1)) {
    if (line.startsWith("#") || line.startsWith("Outros textos")) break;
    const cells = line.split("|").map((cell) => cell.trim());
    const key = /^`([a-z_.]+)`/.exec(cells[1] ?? "")?.[1];
    if (!key) continue;
    rows.push({
      key,
      title: cells[2]!,
      message: cells[3]!,
      nextStep: cells[4] === "—" ? null : cells[4]!,
    });
  }
  return rows;
}

/** A mensagem da spec vira um padrão: `{…}` aceita qualquer texto preenchido pelo serviço. */
function messagePattern(message: string): RegExp {
  const escaped = message
    .split(/\{[^}]+\}/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".+");
  return new RegExp(`^${escaped}$`);
}

const repo = (
  n: number,
  overrides: Partial<RepositoryHealthSnapshot>,
): RepositoryHealthSnapshot => ({
  id: `018f4c1e-0000-7000-8000-0000000000a${n}`,
  fullName: `acme/repo-${n}`,
  claudeMd: { status: "valid", missingSections: [] },
  claudeMdConflicts: [],
  profile: { stack: "Node", testCommand: "pnpm test", lintCommand: "pnpm lint", buildCommand: "x" },
  ...overrides,
});

/** Tudo o que pode estar pendente, em três retratos (integração ausente, com problema e conectada sem webhook). */
function pendingSnapshots(): HealthSnapshot[] {
  const base: HealthSnapshot = {
    appUrl: "https://app.test",
    plugin: { version: "0.0.1", minVersion: "0.2.0" },
    integrations: { issueTracker: null, git: null },
    statusMappingMissingStates: ["escalated"],
    staleMappedStatuses: ["Aprovado"],
    issueTrackerWebhookMissing: true,
    rules: {
      activeCount: 0,
      conflicts: [{ aTitle: "Regra A", aVersion: 1, bTitle: "Regra B", bVersion: 2 }],
    },
    failedDocuments: 2,
    templates: { missingTypes: ["spike"], hasRequiredField: false },
    definitionOfReadyCount: 0,
    project: { id: "018f4c1e-0000-7000-8000-0000000000b1", missingConventions: ["branch", "PR"] },
    repositories: [
      repo(1, { claudeMd: { status: "missing", missingSections: [] } }),
      repo(2, { claudeMd: { status: "unknown", missingSections: [] } }),
      repo(3, { claudeMd: { status: "invalid", missingSections: ["Exemplos de referência"] } }),
      repo(4, {
        claudeMdConflicts: [{ ruleTitle: "Regra A", ruleVersion: 3, explanation: "Diverge." }],
        profile: { stack: null, testCommand: null, lintCommand: " ", buildCommand: null },
      }),
    ],
  };
  const broken = { status: "error" as const, missingScopes: ["read:jira-work"] };
  // O item do webhook só aparece com o Jira conectado e saudável.
  const connected = { status: "connected" as const, missingScopes: [] };
  return [
    base,
    { ...base, integrations: { issueTracker: broken, git: broken } },
    { ...base, integrations: { issueTracker: connected, git: connected } },
  ];
}

describe("textos das checagens × tabela da spec 008", () => {
  const rows = specRows();
  const local = new Set<string>(LOCAL_HEALTH_CHECK_KEYS);
  const serverRows = rows.filter((row) => !local.has(row.key));

  it("a tabela da spec cobre todas as checagens do servidor, e só elas e as locais", () => {
    expect(new Set(serverRows.map((row) => row.key))).toEqual(
      new Set(HEALTH_CHECK_CATALOG.map((definition) => definition.key)),
    );
    expect(new Set(rows.filter((row) => local.has(row.key)).map((row) => row.key))).toEqual(local);
  });

  it.each(HEALTH_CHECK_CATALOG.map((definition) => [definition.key, definition] as const))(
    "%s: título e próximo passo do catálogo são os da spec",
    (key, definition) => {
      const [first] = serverRows.filter((row) => row.key === key);
      expect(definition.title).toBe(first!.title);
      expect(definition.nextStep).toBe(first!.nextStep);
    },
  );

  it("cada item pendente sai com a mensagem e o próximo passo de uma linha da spec", () => {
    const pending = pendingSnapshots()
      .flatMap((snapshot) => evaluateConfigHealth(snapshot))
      .filter((check) => check.status !== "ok");
    const used = new Set<SpecRow>();
    for (const check of pending) {
      const row = serverRows.find(
        (candidate) =>
          candidate.key === check.key &&
          messagePattern(candidate.message).test(check.message) &&
          candidate.nextStep === check.nextStep,
      );
      expect(row, `${check.key}: "${check.message}" / "${check.nextStep}"`).toBeDefined();
      expect(check.title).toBe(row!.title);
      used.add(row!);
    }
    // Toda linha da spec foi exercitada (inclusive "ainda não verificado").
    expect(serverRows.filter((row) => !used.has(row)).map((row) => row.key)).toEqual([]);
  });
});
