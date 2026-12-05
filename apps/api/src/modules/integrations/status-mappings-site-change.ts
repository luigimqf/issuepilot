// Troca de site do Jira (spec 002 › Decisões, terceira revisão): os ids de status do mapeamento eram do site
// anterior. Roda na transação da conexão: limpa os status de todos os escopos, mantém as labels (regras em
// `clearExternalStatuses`, no domínio) e grava `status_mapping.updated` por escopo alterado.
import { appendEvent, statusMappingsRepo, type StatusMappingRow, type Tx } from "@issue-pilot/db";
import { clearExternalStatuses, type StatusMappingEntry } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";

const toEntry = (row: StatusMappingRow): StatusMappingEntry => ({
  state: row.state,
  externalStatus: row.externalStatus,
  externalStatusName: row.externalStatusName,
  labels: row.labels,
});

export async function clearStatusesAfterSiteChange(
  tx: Tx,
  tenantId: string,
  actorId: string,
): Promise<void> {
  const byScope = new Map<string | null, StatusMappingRow[]>();
  for (const row of await statusMappingsRepo.listAllStatusMappings(tx)) {
    byScope.set(row.projectId, [...(byScope.get(row.projectId) ?? []), row]);
  }
  for (const [projectId, rows] of byScope) {
    // Escopo sem nenhum status não muda: nada a gravar nem a auditar.
    if (!rows.some((row) => row.externalStatus !== null)) continue;
    const scope = projectId ? "project" : "tenant";
    const cleared = clearExternalStatuses(rows.map(toEntry), scope);
    await statusMappingsRepo.replaceStatusMappings(
      tx,
      { tenantId, projectId },
      cleared.map((entry) => ({ id: uuidv7(), ...entry })),
    );
    await appendEvent(tx, {
      tenantId,
      eventType: "status_mapping.updated",
      actorType: "user",
      actorId,
      projectId,
      payload: { scope, states: cleared.map((e) => e.state), reason: "site_changed" },
    });
  }
}
