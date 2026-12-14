// Checkpoint 1 (RF-017; feature 011): o dev aprova o plano da versão que revisou. Pura: a API a chama com a
// tarefa travada e grava `specs.approved_version`, a transição e o `checkpoint.approved` na mesma transação.
import type { IssueState } from "../integrations/status-mapping.js";

export type PlanApprovalDecision =
  | { ok: true }
  /** A tarefa não está em `spec_review` (ou não tem spec): não há o que aprovar. */
  | { ok: false; error: "invalid_state" }
  /** A versão revisada não é a atual: outra sessão salvou uma mais nova. */
  | { ok: false; error: "stale"; currentVersion: number };

export function decidePlanApproval(input: {
  state: IssueState;
  /** Versão atual da spec; nulo se a tarefa não tem spec. */
  currentVersion: number | null;
  /** Versão que o dev revisou. */
  specVersion: number;
}): PlanApprovalDecision {
  if (input.state !== "spec_review" || input.currentVersion === null) {
    return { ok: false, error: "invalid_state" };
  }
  if (input.specVersion !== input.currentVersion) {
    return { ok: false, error: "stale", currentVersion: input.currentVersion };
  }
  return { ok: true };
}
