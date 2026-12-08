// Pasta do storage fake do e2e (`STORAGE_FAKE_DIR`): a API grava o arquivo e o worker o lê. É apagada no fim
// da execução (globalTeardown do Playwright): cada execução deixaria mais de 12 MB na pasta temporária.
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const E2E_STORAGE_DIR = join(tmpdir(), "issue-pilot-e2e-storage");

export default function cleanE2eStorage(): void {
  rmSync(E2E_STORAGE_DIR, { recursive: true, force: true });
}
