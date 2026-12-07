// Regras e versões (feature 005). `rules` guarda o estado atual e `rule_versions` os retratos imutáveis.
// Toda função recebe a transação de `withTenant`: o RLS garante o tenant. O escopo não tem FK (o repositório
// pode ter sido desvinculado), então o projeto e o nome do escopo vêm por LEFT JOIN.
import { and, asc, count, desc, eq, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Tx } from "../client.js";
import { projects, users } from "../schema/identity.js";
import { repositories } from "../schema/projects.js";
import { rules, ruleVersions } from "../schema/rules.js";

export type RuleRow = typeof rules.$inferSelect;
export type RuleVersionRow = typeof ruleVersions.$inferSelect;
export type RuleStatusValue = RuleRow["status"];
export type RuleScopeTypeValue = RuleRow["scopeType"];
export type RuleSeverityValue = RuleVersionRow["severity"];
export type RuleCategoryValue = RuleVersionRow["category"];

/** Regra com o conteúdo da versão atual e o escopo resolvido. */
export interface RuleView extends RuleRow {
  currentVersionId: string;
  title: string;
  description: string;
  category: RuleCategoryValue;
  severity: RuleSeverityValue;
  /** Projeto da regra: o do escopo `project`, ou o do repositório; nulo no `tenant` e em repositório desvinculado. */
  projectId: string | null;
  /** Nome do projeto ou `dono/nome` do repositório; nulo no `tenant` e em repositório desvinculado. */
  scopeName: string | null;
  approvedByName: string | null;
}

export interface RuleVersionView extends RuleVersionRow {
  createdByName: string | null;
}

const approver = alias(users, "approver");

/** Projeto da regra, já resolvido pelo escopo. */
const projectIdSql = sql<string | null>`case ${rules.scopeType}
  when 'project' then ${projects.id}
  when 'repository' then ${repositories.projectId}
  end`;
const scopeNameSql = sql<string | null>`case ${rules.scopeType}
  when 'project' then ${projects.name}
  when 'repository' then ${repositories.fullName}
  end`;

function selectViews(tx: Tx) {
  return tx
    .select({
      rule: rules,
      currentVersionId: ruleVersions.id,
      title: ruleVersions.title,
      description: ruleVersions.description,
      category: ruleVersions.category,
      severity: ruleVersions.severity,
      projectId: projectIdSql,
      scopeName: scopeNameSql,
      approvedByName: approver.name,
    })
    .from(rules)
    .innerJoin(
      ruleVersions,
      and(
        eq(ruleVersions.tenantId, rules.tenantId),
        eq(ruleVersions.ruleId, rules.id),
        eq(ruleVersions.version, rules.currentVersion),
      ),
    )
    .leftJoin(projects, and(eq(rules.scopeType, "project"), eq(projects.id, rules.scopeId)))
    .leftJoin(
      repositories,
      and(eq(rules.scopeType, "repository"), eq(repositories.id, rules.scopeId)),
    )
    .leftJoin(approver, eq(approver.id, rules.approvedBy));
}

type ViewRow = Awaited<ReturnType<typeof selectViews>>[number];

const toView = ({ rule, ...rest }: ViewRow): RuleView => ({ ...rule, ...rest });

/** Em ordem de título (sem diferenciar maiúsculas). */
const byTitle = [asc(sql`lower(${ruleVersions.title})`), asc(rules.id)];

/** Regras que o usuário pode ler: as de tenant e as dos projetos visíveis (com os repositórios deles). */
function visibleTo(projectIds: string[] | null): SQL | undefined {
  if (projectIds === null) return undefined;
  if (projectIds.length === 0) return eq(rules.scopeType, "tenant");
  return or(
    eq(rules.scopeType, "tenant"),
    inArray(projects.id, projectIds),
    inArray(repositories.projectId, projectIds),
  );
}

export interface ListRulesOptions {
  status?: RuleStatusValue;
  severity?: RuleSeverityValue;
  category?: RuleCategoryValue;
  /** `null` = todos os projetos do tenant; senão só as regras de tenant e as desses projetos. */
  projectIds: string[] | null;
  page: number;
  pageSize: number;
}

export async function listRules(
  tx: Tx,
  options: ListRulesOptions,
): Promise<{ rows: RuleView[]; total: number }> {
  const filters: SQL[] = [];
  if (options.status) filters.push(eq(rules.status, options.status));
  if (options.severity) filters.push(eq(ruleVersions.severity, options.severity));
  if (options.category) filters.push(eq(ruleVersions.category, options.category));
  const visibility = visibleTo(options.projectIds);
  if (visibility) filters.push(visibility);
  const where = filters.length > 0 ? and(...filters) : undefined;

  const [totalRow] = await tx
    .select({ total: count() })
    .from(rules)
    .innerJoin(
      ruleVersions,
      and(
        eq(ruleVersions.tenantId, rules.tenantId),
        eq(ruleVersions.ruleId, rules.id),
        eq(ruleVersions.version, rules.currentVersion),
      ),
    )
    .leftJoin(projects, and(eq(rules.scopeType, "project"), eq(projects.id, rules.scopeId)))
    .leftJoin(
      repositories,
      and(eq(rules.scopeType, "repository"), eq(repositories.id, rules.scopeId)),
    )
    .where(where);
  const rows = await selectViews(tx)
    .where(where)
    .orderBy(...byTitle)
    .limit(options.pageSize)
    .offset((options.page - 1) * options.pageSize);
  return { rows: rows.map(toView), total: totalRow?.total ?? 0 };
}

/**
 * Regras efetivas de um repositório: as ativas de tenant, do projeto do repositório e do próprio
 * repositório, nessa ordem de escopo e depois por título.
 */
export async function listEffectiveRules(
  tx: Tx,
  repository: { id: string; projectId: string },
): Promise<RuleView[]> {
  const rows = await selectViews(tx)
    .where(
      and(
        eq(rules.status, "active"),
        or(
          eq(rules.scopeType, "tenant"),
          and(eq(rules.scopeType, "project"), eq(rules.scopeId, repository.projectId)),
          and(eq(rules.scopeType, "repository"), eq(rules.scopeId, repository.id)),
        ),
      ),
    )
    .orderBy(asc(rules.scopeType), ...byTitle);
  return rows.map(toView);
}

/** Todas as regras ativas do tenant (candidatas da checagem de consistência). */
export async function listActiveRules(tx: Tx): Promise<RuleView[]> {
  const rows = await selectViews(tx)
    .where(eq(rules.status, "active"))
    .orderBy(...byTitle);
  return rows.map(toView);
}

export async function findRule(tx: Tx, ruleId: string): Promise<RuleView | null> {
  const [row] = await selectViews(tx).where(eq(rules.id, ruleId));
  return row ? toView(row) : null;
}

export interface NewRuleValues {
  id: string;
  versionId: string;
  tenantId: string;
  scopeType: RuleScopeTypeValue;
  scopeId: string | null;
  title: string;
  description: string;
  category: RuleCategoryValue;
  severity: RuleSeverityValue;
}

async function insertWithFirstVersion(
  tx: Tx,
  values: NewRuleValues,
  extra: {
    status: RuleStatusValue;
    createdBy: string | null;
    sourceDocumentVersionId: string | null;
  },
): Promise<RuleView> {
  await tx.insert(rules).values({
    id: values.id,
    tenantId: values.tenantId,
    scopeType: values.scopeType,
    scopeId: values.scopeId,
    status: extra.status,
    currentVersion: 1,
    sourceDocumentVersionId: extra.sourceDocumentVersionId,
  });
  await tx.insert(ruleVersions).values({
    id: values.versionId,
    tenantId: values.tenantId,
    ruleId: values.id,
    version: 1,
    title: values.title,
    description: values.description,
    category: values.category,
    severity: values.severity,
    createdBy: extra.createdBy,
  });
  return (await findRule(tx, values.id))!;
}

/** Regra criada por uma pessoa (ou pelo sistema, com `createdBy` nulo): nasce ativa na versão 1. */
export function insertRule(
  tx: Tx,
  values: NewRuleValues & { createdBy: string | null },
): Promise<RuleView> {
  return insertWithFirstVersion(tx, values, {
    status: "active",
    createdBy: values.createdBy,
    sourceDocumentVersionId: null,
  });
}

/**
 * Regra sugerida pela IA a partir de uma versão de documento (feature 006): nasce `suggested`, sem autor.
 * `sourceDocumentVersionId` ainda não tem FK (a tabela de documentos chega com a 006).
 */
export function insertSuggestedRule(
  tx: Tx,
  values: NewRuleValues & { sourceDocumentVersionId: string },
): Promise<RuleView> {
  return insertWithFirstVersion(tx, values, {
    status: "suggested",
    createdBy: null,
    sourceDocumentVersionId: values.sourceDocumentVersionId,
  });
}

/**
 * Versão nova de uma regra ativa. O `UPDATE` soma 1 a `current_version` e trava a linha, então duas edições
 * simultâneas recebem versões diferentes. Devolve nulo se a regra não existe ou não está ativa.
 */
export async function addRuleVersion(
  tx: Tx,
  ruleId: string,
  values: {
    versionId: string;
    title: string;
    description: string;
    category: RuleCategoryValue;
    severity: RuleSeverityValue;
    createdBy: string | null;
  },
): Promise<RuleView | null> {
  const [updated] = await tx
    .update(rules)
    .set({ currentVersion: sql`${rules.currentVersion} + 1`, updatedAt: sql`now()` })
    .where(and(eq(rules.id, ruleId), eq(rules.status, "active")))
    .returning({ tenantId: rules.tenantId, version: rules.currentVersion });
  if (!updated) return null;
  await tx.insert(ruleVersions).values({
    id: values.versionId,
    tenantId: updated.tenantId,
    ruleId,
    version: updated.version,
    title: values.title,
    description: values.description,
    category: values.category,
    severity: values.severity,
    createdBy: values.createdBy,
  });
  return findRule(tx, ruleId);
}

/**
 * Muda o status só se a regra ainda está em `from` (duas decisões simultâneas: uma vence). `approvedBy`
 * grava o aprovador e a data. Devolve nulo se a regra não existe ou já saiu de `from`.
 */
export async function setRuleStatus(
  tx: Tx,
  ruleId: string,
  change: { from: RuleStatusValue; to: RuleStatusValue; approvedBy?: string },
): Promise<RuleView | null> {
  const updated = await tx
    .update(rules)
    .set({
      status: change.to,
      updatedAt: sql`now()`,
      ...(change.approvedBy ? { approvedBy: change.approvedBy, approvedAt: sql`now()` } : {}),
    })
    .where(and(eq(rules.id, ruleId), eq(rules.status, change.from)))
    .returning({ id: rules.id });
  return updated.length > 0 ? findRule(tx, ruleId) : null;
}

/**
 * Arquiva as regras ativas de escopo `repository` de um repositório (desvínculo). Chame antes de apagar o
 * repositório, na mesma transação, para a regra devolvida ainda trazer o nome e o projeto.
 */
export async function archiveRepositoryRules(tx: Tx, repositoryId: string): Promise<RuleView[]> {
  const archived = await tx
    .update(rules)
    .set({ status: "archived", updatedAt: sql`now()` })
    .where(
      and(
        eq(rules.scopeType, "repository"),
        eq(rules.scopeId, repositoryId),
        eq(rules.status, "active"),
      ),
    )
    .returning({ id: rules.id });
  if (archived.length === 0) return [];
  const rows = await selectViews(tx)
    .where(
      inArray(
        rules.id,
        archived.map((r) => r.id),
      ),
    )
    .orderBy(...byTitle);
  return rows.map(toView);
}

/** Histórico da regra, da versão mais nova para a mais antiga, com o nome do autor. */
export async function listRuleVersions(tx: Tx, ruleId: string): Promise<RuleVersionView[]> {
  const rows = await tx
    .select({ version: ruleVersions, createdByName: users.name })
    .from(ruleVersions)
    .leftJoin(users, eq(users.id, ruleVersions.createdBy))
    .where(eq(ruleVersions.ruleId, ruleId))
    .orderBy(desc(ruleVersions.version));
  return rows.map(({ version, createdByName }) => ({ ...version, createdByName }));
}

/** A checagem de consistência conferiu `version`. Nunca volta para uma versão anterior. */
export async function markConsistencyChecked(
  tx: Tx,
  ruleId: string,
  version: number,
): Promise<void> {
  await tx
    .update(rules)
    .set({ consistencyCheckedVersion: version })
    .where(
      and(
        eq(rules.id, ruleId),
        or(isNull(rules.consistencyCheckedVersion), lt(rules.consistencyCheckedVersion, version)),
      ),
    );
}

/** Regras ativas cuja versão atual ainda não passou pela checagem de consistência, com essa versão. */
export async function listRulesPendingConsistency(
  tx: Tx,
): Promise<Array<{ ruleId: string; version: number }>> {
  return tx
    .select({ ruleId: rules.id, version: rules.currentVersion })
    .from(rules)
    .where(
      and(
        eq(rules.status, "active"),
        or(
          isNull(rules.consistencyCheckedVersion),
          lt(rules.consistencyCheckedVersion, rules.currentVersion),
        ),
      ),
    )
    .orderBy(asc(rules.createdAt), asc(rules.id));
}
