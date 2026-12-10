// Pasta do storage fake do e2e (`STORAGE_FAKE_DIR`): a API grava o arquivo e o worker o lê. É apagada no fim
// da execução (globalTeardown do Playwright): cada execução deixaria mais de 12 MB na pasta temporária.
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const E2E_STORAGE_DIR = join(tmpdir(), "issue-pilot-e2e-storage");
/**
 * Pasta do fake do Jira (`INTEGRATIONS_FAKE_DIR`, feature 010): a API, o worker e os testes leem e gravam as
 * mesmas tarefas e os mesmos comentários.
 */
export const E2E_FAKE_JIRA_DIR = join(tmpdir(), "issue-pilot-e2e-fake-jira");

export default function cleanE2eStorage(): void {
  rmSync(E2E_STORAGE_DIR, { recursive: true, force: true });
  rmSync(E2E_FAKE_JIRA_DIR, { recursive: true, force: true });
}
