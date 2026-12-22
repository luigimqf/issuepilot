// Leitura de eventos de domínio do tenant corrente (auditoria; tela na feature 015).
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { Tx } from "../client.js";
import {
  PROJECT_PAYLOAD_EVENT_TYPES,
  RULE_EVENT_TYPES,
  TENANT_ONLY_EVENT_TYPES,
} from "../event-types.js";
import { domainEvents } from "../schema/events.js";
import { issues } from "../schema/issues.js";

export type DomainEventRow = typeof domainEvents.$inferSelect;

export async function listEventsByType(tx: Tx, eventType: string): Promise<DomainEventRow[]> {
  return tx
    .select()
    .from(domainEvents)
    .where(eq(domainEvents.eventType, eventType))
    .orderBy(asc(domainEvents.id));
}

/**
 * A tarefa já tem um evento deste tipo gravado para esta entrega do webhook (`payload.deliveryId`)? Feature
 * 010: a entrega processada de novo depois de uma falha não repete `issue.opt_in_label_removed`.
 */
export async function hasIssueEventForDelivery(
  tx: Tx,
  input: { issueId: string; eventType: string; deliveryId: string },
): Promise<boolean> {
  const [row] = await tx
    .select({ id: domainEvents.id })
    .from(domainEvents)
    .where(
      and(
        eq(domainEvents.issueId, input.issueId),
        eq(domainEvents.eventType, input.eventType),
        sql`${domainEvents.payload}->>'deliveryId' = ${input.deliveryId}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * O pedido deste comentário foi gravado (`issue.comment_requested` com o `commentId`)? Feature 012: o job do
 * comentário entra na fila antes do commit, e o worker só publica o que a transação confirmou.
 */
export async function hasCommentRequested(
  tx: Tx,
  input: { issueId: string; commentId: string },
): Promise<boolean> {
  const [row] = await tx
    .select({ id: domainEvents.id })
    .from(domainEvents)
    .where(
      and(
        eq(domainEvents.issueId, input.issueId),
        eq(domainEvents.eventType, "issue.comment_requested"),
        sql`${domainEvents.payload}->>'commentId' = ${input.commentId}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Já existe `issue.intake_skipped` para esta tarefa do tracker? (feature 010: o comentário de tipo não
 * suportado é feito uma vez só, e a tarefa não tem linha em `issues` para guardar isso.)
 */
export async function hasIntakeSkipped(
  tx: Tx,
  provider: string,
  externalId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: domainEvents.id })
    .from(domainEvents)
    .where(
      and(
        eq(domainEvents.eventType, "issue.intake_skipped"),
        sql`${domainEvents.payload}->>'provider' = ${provider}`,
        sql`${domainEvents.payload}->>'externalId' = ${externalId}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

// ── Auditoria (feature 015, ADR-0019) ──

/** Evento com a chave da tarefa dele (nula em evento sem tarefa). */
export type AuditEventRow = DomainEventRow & { issueKey: string | null };

/**
 * O que quem lê enxerga (`auditVisibility`, em packages/domain): tudo, ou só os projetos em que tem
 * `audit.read` (menos os de papel, `TENANT_ONLY_EVENT_TYPES`), mais os eventos de regra sem projeto.
 */
export type AuditVisibilityFilter =
  { kind: "all" } | { kind: "projects"; projectIds: readonly string[] };

export interface AuditEventFilter {
  visibility: AuditVisibilityFilter;
  issueKey?: string;
  projectId?: string;
  /** Id de usuário (casa também com quem executou o agente) ou nome de agente. */
  actorId?: string;
  eventType?: string;
  /** Inclusivo. */
  from?: Date;
  /** Exclusivo. */
  to?: Date;
  order: "asc" | "desc";
  limit: number;
  offset: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const payloadProjectId = sql<string | null>`${domainEvents.payload}->>'projectId'`;

/**
 * Eventos destes projetos: pela coluna e, nos tipos de projeto e de repositório gravados antes da 015 sem a
 * coluna, pelo `projectId` do payload (a tabela é append-only; as linhas antigas não foram corrigidas).
 */
function ofProjects(projectIds: readonly string[]): SQL | undefined {
  if (projectIds.length === 0) return sql`false`;
  return or(
    inArray(domainEvents.projectId, [...projectIds]),
    and(
      isNull(domainEvents.projectId),
      inArray(domainEvents.eventType, [...PROJECT_PAYLOAD_EVENT_TYPES]),
      inArray(payloadProjectId, [...projectIds]),
    ),
  );
}

function visibleTo(visibility: AuditVisibilityFilter): SQL | undefined {
  if (visibility.kind === "all") return undefined;
  return or(
    and(
      ofProjects(visibility.projectIds),
      notInArray(domainEvents.eventType, [...TENANT_ONLY_EVENT_TYPES]),
    ),
    and(isNull(domainEvents.projectId), inArray(domainEvents.eventType, [...RULE_EVENT_TYPES])),
  );
}

function matching(filter: Omit<AuditEventFilter, "order" | "limit" | "offset">): SQL | undefined {
  return and(
    visibleTo(filter.visibility),
    filter.issueKey === undefined ? undefined : eq(issues.externalKey, filter.issueKey),
    filter.projectId === undefined ? undefined : ofProjects([filter.projectId]),
    filter.actorId === undefined
      ? undefined
      : UUID.test(filter.actorId)
        ? or(
            eq(domainEvents.actorId, filter.actorId),
            eq(domainEvents.onBehalfOfUserId, filter.actorId),
          )
        : eq(domainEvents.actorId, filter.actorId),
    filter.eventType === undefined ? undefined : eq(domainEvents.eventType, filter.eventType),
    filter.from === undefined ? undefined : gte(domainEvents.occurredAt, filter.from),
    filter.to === undefined ? undefined : lt(domainEvents.occurredAt, filter.to),
  );
}

const auditColumns = {
  id: domainEvents.id,
  tenantId: domainEvents.tenantId,
  projectId: domainEvents.projectId,
  teamId: domainEvents.teamId,
  issueId: domainEvents.issueId,
  actorType: domainEvents.actorType,
  actorId: domainEvents.actorId,
  onBehalfOfUserId: domainEvents.onBehalfOfUserId,
  eventType: domainEvents.eventType,
  fromState: domainEvents.fromState,
  toState: domainEvents.toState,
  specVersion: domainEvents.specVersion,
  ruleVersionIds: domainEvents.ruleVersionIds,
  payload: domainEvents.payload,
  occurredAt: domainEvents.occurredAt,
  issueKey: issues.externalKey,
};

/**
 * Página da trilha de auditoria do tenant corrente, com o total do filtro. A ordem é `occurred_at` e `id` (o id
 * desempata eventos da mesma transação).
 */
export async function listAuditEvents(
  tx: Tx,
  filter: AuditEventFilter,
): Promise<{ rows: AuditEventRow[]; total: number }> {
  const where = matching(filter);
  const direction = filter.order === "asc" ? asc : desc;
  const rows = await tx
    .select(auditColumns)
    .from(domainEvents)
    .leftJoin(issues, eq(issues.id, domainEvents.issueId))
    .where(where)
    .orderBy(direction(domainEvents.occurredAt), direction(domainEvents.id))
    .limit(filter.limit)
    .offset(filter.offset);
  const [counted] = await tx
    .select({ total: count() })
    .from(domainEvents)
    .leftJoin(issues, eq(issues.id, domainEvents.issueId))
    .where(where);
  return { rows, total: counted?.total ?? 0 };
}

const MAX_EVENT_ID = 9223372036854775807n;

/**
 * Um evento pelo id (o `bigint` em texto), se estiver no escopo de quem lê; senão, nulo. Id acima do maior
 * `bigint` do Postgres não existe: nulo, sem consultar (o banco recusaria o valor).
 */
export async function findAuditEvent(
  tx: Tx,
  eventId: string,
  visibility: AuditVisibilityFilter,
): Promise<AuditEventRow | null> {
  const id = BigInt(eventId);
  if (id > MAX_EVENT_ID) return null;
  const [row] = await tx
    .select(auditColumns)
    .from(domainEvents)
    .leftJoin(issues, eq(issues.id, domainEvents.issueId))
    .where(and(eq(domainEvents.id, id), visibleTo(visibility)))
    .limit(1);
  return row ?? null;
}

/**
 * Ids dos usuários que aparecem na trilha que quem lê enxerga: ator `user` ou quem executou um agente. É o que
 * alimenta o filtro "Pessoa ou agente" (quem lê a auditoria não lista usuários).
 */
export async function listAuditActorUserIds(
  tx: Tx,
  visibility: AuditVisibilityFilter,
): Promise<string[]> {
  const visible = visibleTo(visibility);
  const actors = await tx
    .selectDistinct({ id: domainEvents.actorId })
    .from(domainEvents)
    .where(and(eq(domainEvents.actorType, "user"), isNotNull(domainEvents.actorId), visible));
  const executors = await tx
    .selectDistinct({ id: domainEvents.onBehalfOfUserId })
    .from(domainEvents)
    .where(and(isNotNull(domainEvents.onBehalfOfUserId), visible));
  const ids = [...actors, ...executors].flatMap((row) =>
    row.id && UUID.test(row.id) ? [row.id] : [],
  );
  return [...new Set(ids)];
}
