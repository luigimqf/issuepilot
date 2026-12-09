// Textos das checagens locais do plugin × a tabela aprovada na spec 008 ("Textos das checagens"). As do
// servidor são conferidas no domínio (`apps/api/tests/config-health-spec-texts.test.ts`).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CONFIG_HEALTH_MESSAGES, LOCAL_HEALTH_CHECKS } from "../src/index.js";

const SPEC = resolve(
  import.meta.dirname,
  "../../../specs/features/008-saude-configuracao/spec.md",
);

/** Linhas da tabela da spec para uma chave: título, mensagem e próximo passo. */
function rowsOf(key: string): Array<{ title: string; message: string; nextStep: string }> {
  const text = readFileSync(SPEC, "utf8");
  const section = text.slice(text.indexOf("### Textos das checagens"));
  return section
    .slice(0, section.indexOf("Outros textos novos do CLI"))
    .split(/\r?\n/)
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .filter((cells) => (cells[1] ?? "").startsWith(`\`${key}\``))
    .map((cells) => ({ title: cells[2]!, message: cells[3]!, nextStep: cells[4]! }));
}

describe("checagens locais × tabela da spec 008", () => {
  it.each(Object.values(LOCAL_HEALTH_CHECKS).map((check) => [check.key, check.title] as const))(
    "%s: o título é o da spec",
    (key, title) => {
      const rows = rowsOf(key);
      expect(rows.length, key).toBeGreaterThan(0);
      for (const row of rows) expect(row.title).toBe(title);
    },
  );

  it("mensagens e próximos passos das checagens locais", () => {
    const [linked] = rowsOf("auth.repository_linked");
    expect(CONFIG_HEALTH_MESSAGES.repositoryNotLinked).toBe(linked!.message);
    expect(CONFIG_HEALTH_MESSAGES.repositoryNotLinkedNextStep).toBe(linked!.nextStep);

    const [differs, tooLarge] = rowsOf("claude_md.local_matches");
    expect(CONFIG_HEALTH_MESSAGES.localClaudeMdDiffers).toBe(differs!.message);
    expect(CONFIG_HEALTH_MESSAGES.localClaudeMdDiffersNextStep).toBe(differs!.nextStep);
    expect(CONFIG_HEALTH_MESSAGES.localClaudeMdTooLarge).toBe(tooLarge!.message);
    expect(CONFIG_HEALTH_MESSAGES.localClaudeMdTooLargeNextStep).toBe(tooLarge!.nextStep);

    const [commands] = rowsOf("project_profile.commands_executable");
    const fill = (template: string) =>
      template
        .split("{teste, lint, typecheck ou build}")
        .join("teste")
        .split("{executável}")
        .join("pnpm");
    expect(CONFIG_HEALTH_MESSAGES.commandNotExecutable("teste", "pnpm")).toBe(
      fill(commands!.message),
    );
    expect(CONFIG_HEALTH_MESSAGES.commandNotExecutableNextStep("pnpm")).toBe(
      fill(commands!.nextStep),
    );
  });
});
