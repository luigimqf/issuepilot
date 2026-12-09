import { describe, expect, it } from "vitest";
import {
  currentOnboardingStep,
  nextOnboardingStep,
  ONBOARDING_STEP_LABELS,
  ONBOARDING_WIZARD_STEPS,
} from "../src/index.js";

describe("onboarding guiado (RF-013)", () => {
  it("cinco etapas, na ordem, com os rótulos da spec", () => {
    expect(ONBOARDING_WIZARD_STEPS.map((step) => ONBOARDING_STEP_LABELS[step])).toEqual([
      "Dados da empresa",
      "Integrações",
      "Usuários",
      "Regras e documentos",
      "Primeiro projeto",
    ]);
  });

  it("a etapa atual é a seguinte à última concluída", () => {
    expect(currentOnboardingStep(null)).toBe("company");
    expect(currentOnboardingStep("company")).toBe("integrations");
    expect(currentOnboardingStep("integrations")).toBe("users");
    expect(currentOnboardingStep("rules_and_documents")).toBe("first_project");
    expect(currentOnboardingStep("first_project")).toBeNull();
    expect(currentOnboardingStep("done")).toBeNull();
  });

  it("concluir a última etapa encerra o assistente", () => {
    expect(nextOnboardingStep("company")).toBe("company");
    expect(nextOnboardingStep("users")).toBe("users");
    expect(nextOnboardingStep("first_project")).toBe("done");
  });
});
