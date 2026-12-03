import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error módulo .mjs sem tipos
import { generate, themePath } from "../scripts/generate-theme.mjs";

describe("tema do console", () => {
  it("app/theme.css está em dia com design/tokens.json (rode pnpm --filter @issue-pilot/web theme:generate)", () => {
    expect(readFileSync(themePath, "utf8")).toBe(generate());
  });

  it("tem as cores dos temas claro e escuro", () => {
    const css = generate() as string;
    expect(css).toContain("--primary: #2563eb;");
    expect(css).toMatch(/\.dark \{[^}]*--primary: #60a5fa;/s);
  });
});
