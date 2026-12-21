// Como um evento sai pela API da auditoria (feature 015): o nome do ator, quem executou o agente e as versões
// de regra citadas, lidos na mesma transação do tenant.
import type { AuditCitedRule, AuditRule, DomainEvent } from "@issue-pilot/contracts";
import {
  identityRepo,
  rulesRepo,
  type AuditEventRow,
  type RuleVersionRow,
  type Tx,
} from "@issue-pilot/db";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const userIdsOf = (row: AuditEventRow): string[] => [
  // `actor_id` só é um usuário quando o ator é `user`; agente, sistema e webhook levam um nome.
  ...(row.actorType === "user" && row.actorId && UUID.test(row.actorId) ? [row.actorId] : []),
  ...(row.onBehalfOfUserId ? [row.onBehalfOfUserId] : []),
];

export const toCitedRule = (version: RuleVersionRow): AuditCitedRule => ({
  ruleId: version.ruleId,
  ruleVersionId: version.id,
  title: version.title,
  version: version.version,
});

export const toAuditRule = (version: RuleVersionRow): AuditRule => ({
  ...toCitedRule(version),
  severity: version.severity,
  description: version.description,
});

export interface PresentedEvents {
  events: DomainEvent[];
  /** As versões de regra citadas pelos eventos, por id (o detalhe mostra o texto delas). */
  ruleVersions: Map<string, RuleVersionRow>;
}

/** `DomainEvent` do contrato para cada linha, na ordem recebida. */
export async function presentEvents(
  tx: Tx,
  rows: readonly AuditEventRow[],
): Promise<PresentedEvents> {
  const userIds = [...new Set(rows.flatMap(userIdsOf))];
  const users = userIds.length === 0 ? [] : await identityRepo.listUsersByIds(tx, userIds);
  const names = new Map(users.map((user) => [user.id, user.name]));
  const versions = await rulesRepo.listRuleVersionsByIds(
    tx,
    rows.flatMap((row) => row.ruleVersionIds ?? []),
  );
  const ruleVersions = new Map(versions.map((version) => [version.id, version]));
  const events = rows.map((row): DomainEvent => {
    const ruleVersionIds = row.ruleVersionIds ?? [];
    const executor = row.onBehalfOfUserId;
    return {
      id: String(row.id),
      eventType: row.eventType,
      actorType: row.actorType,
      actorId: row.actorId,
      actorName: row.actorType === "user" && row.actorId ? (names.get(row.actorId) ?? null) : null,
      onBehalfOf:
        executor && names.has(executor) ? { id: executor, name: names.get(executor)! } : null,
      projectId: row.projectId,
      issueKey: row.issueKey,
      fromState: row.fromState,
      toState: row.toState,
      specVersion: row.specVersion,
      ruleVersionIds,
      // Na ordem em que o evento as cita; versão que não existe mais fica só no id.
      citedRules: ruleVersionIds.flatMap((id) => {
        const version = ruleVersions.get(id);
        return version ? [toCitedRule(version)] : [];
      }),
      payload: row.payload,
      occurredAt: row.occurredAt.toISOString(),
    };
  });
  return { events, ruleVersions };
}
