// Projetos: só o necessário na feature 001 (seed de testes e FK de atribuições). API e tela na feature 003.
import type { Tx } from "../client.js";
import { projects } from "../schema/identity.js";

export async function insertProject(
  tx: Tx,
  values: {
    id: string;
    tenantId: string;
    name: string;
    issueTrackerProjectKey?: string | null;
    createdAt?: Date;
  },
): Promise<void> {
  await tx.insert(projects).values(values);
}
