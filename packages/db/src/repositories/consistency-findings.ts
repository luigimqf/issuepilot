// Achados de consistência (ADR-0007): conflitos regra × regra calculados no worker (feature 005) e, a partir
// da 008, `CLAUDE.md` × regra. Toda função recebe a transação de `withTenant`.
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Tx } from "../client.js";
import { consistencyFindings } from "../schema/ai.js";
import { projects } from "../schema/identity.js";
import { repositories } from "../schema/projects.js";
import { rules, ruleVersions } from "../schema/rules.js";
import type { RuleScopeTypeValue } from "./rules.js";

export type ConsistencyFindingRow = typeof consistencyFindings.$inferSelect;
export type ConsistencyKindValue = ConsistencyFindingRow["kind"];

/**
 * Grava o achado com os ids das versões em ordem crescente. O único parcial barra o achado aberto repetido:
 * devolve `false` quando o par (ou o repositório e a regra, em `claude_md_rule`) já tem achado aberto (a
 * reexecução do job não duplica). O id é novo a cada chamada: o único conflito possível é o do achado aberto.
 */
export async function insertFinding(
  tx: Tx,
  values: {
    id: string;
    tenantId: string;
    kind: ConsistencyKindValue;
    ruleVersionIds: string[];
    explanation: string;
    /** Só em `claude_md_rule` (feature 008). */
    repositoryId?: string;
    claudeMdCommitSha?: string;
  },
): Promise<boolean> {
  const inserted = await tx
    .insert(consistencyFindings)
    .values({ ...values, ruleVersionIds: [...values.ruleVersionIds].sort() })
    .onConflictDoNothing()
    .returning({ id: consistencyFindings.id });
  return inserted.length > 0;
}

/** Achado aberto de `CLAUDE.md` × regra, com a regra na versão citada. */
export interface OpenClaudeMdFinding {
  findingId: string;
  repositoryId: string;
  ruleId: string;
  ruleVersionId: string;
  ruleTitle: string;
  ruleVersion: number;
  explanation: string;
  claudeMdCommitSha: string | null;
  createdAt: Date;
}

/** Achados `claude_md_rule` abertos dos repositórios informados, do mais antigo ao mais novo. */
export async function listOpenClaudeMdFindings(
  tx: Tx,
  repositoryIds: readonly string[],
): Promise<OpenClaudeMdFinding[]> {
  if (repositoryIds.length === 0) return [];
  const rows = await tx
    .select({
      findingId: consistencyFindings.id,
      repositoryId: consistencyFindings.repositoryId,
      ruleId: ruleVersions.ruleId,
      ruleVersionId: ruleVersions.id,
      ruleTitle: ruleVersions.title,
      ruleVersion: ruleVersions.version,
      explanation: consistencyFindings.explanation,
      claudeMdCommitSha: consistencyFindings.claudeMdCommitSha,
      createdAt: consistencyFindings.createdAt,
    })
    .from(consistencyFindings)
    .innerJoin(ruleVersions, sql`${ruleVersions.id} = any(${consistencyFindings.ruleVersionIds})`)
    .where(
      and(
        eq(consistencyFindings.kind, "claude_md_rule"),
        isNull(consistencyFindings.resolvedAt),
        inArray(consistencyFindings.repositoryId, [...repositoryIds]),
      ),
    )
    .orderBy(consistencyFindings.createdAt, consistencyFindings.id);
  return rows.map((row) => ({ ...row, repositoryId: row.repositoryId! }));
}

/**
 * Resolve os achados `claude_md_rule` abertos do repositório (o conteúdo mudou, o arquivo sumiu ou o
 * repositório foi desvinculado) ou, com `ruleId`, só os que citam versões daquela regra. Devolve quantos.
 */
export async function resolveClaudeMdFindings(
  tx: Tx,
  repositoryId: string,
  options: { ruleId?: string } = {},
): Promise<number> {
  const resolved = await tx
    .update(consistencyFindings)
    .set({ resolvedAt: sql`now()` })
    .where(
      and(
        eq(consistencyFindings.kind, "claude_md_rule"),
        eq(consistencyFindings.repositoryId, repositoryId),
        isNull(consistencyFindings.resolvedAt),
        options.ruleId
          ? sql`${consistencyFindings.ruleVersionIds} && array(
              select ${ruleVersions.id} from ${ruleVersions} where ${ruleVersions.ruleId} = ${options.ruleId}
            )`
          : undefined,
      ),
    )
    .returning({ id: consistencyFindings.id });
  return resolved.length;
}

/**
 * Resolve os achados abertos que citam alguma versão da regra (ela ganhou versão ou deixou de estar ativa).
 * Devolve quantos foram resolvidos.
 */
export async function resolveFindingsForRule(tx: Tx, ruleId: string): Promise<number> {
  const resolved = await tx
    .update(consistencyFindings)
    .set({ resolvedAt: sql`now()` })
    .where(
      and(
        isNull(consistencyFindings.resolvedAt),
        sql`${consistencyFindings.ruleVersionIds} && array(
          select ${ruleVersions.id} from ${ruleVersions} where ${ruleVersions.ruleId} = ${ruleId}
        )`,
      ),
    )
    .returning({ id: consistencyFindings.id });
  return resolved.length;
}

/** Aviso de uma regra: o achado aberto visto do lado dela, com a outra regra na versão citada. */
export interface OpenRuleFinding {
  findingId: string;
  /** A regra da lista pedida. */
  ruleId: string;
  otherRuleId: string;
  otherRuleTitle: string;
  otherRuleVersion: number;
  /** Escopo da outra regra, para quem chama decidir se o usuário pode lê-la. */
  otherScopeType: RuleScopeTypeValue;
  otherScopeId: string | null;
  otherProjectId: string | null;
  explanation: string;
  createdAt: Date;
}

/** Achados regra × regra abertos das regras informadas, um item por lado do par. */
export async function listOpenFindingsForRules(
  tx: Tx,
  ruleIds: string[],
): Promise<OpenRuleFinding[]> {
  if (ruleIds.length === 0) return [];
  const mine = alias(ruleVersions, "mine");
  const other = alias(ruleVersions, "other");
  const otherRule = alias(rules, "other_rule");
  return tx
    .select({
      findingId: consistencyFindings.id,
      ruleId: mine.ruleId,
      otherRuleId: other.ruleId,
      otherRuleTitle: other.title,
      otherRuleVersion: other.version,
      otherScopeType: otherRule.scopeType,
      otherScopeId: otherRule.scopeId,
      otherProjectId: sql<string | null>`case ${otherRule.scopeType}
        when 'project' then ${projects.id}
        when 'repository' then ${repositories.projectId}
        end`,
      explanation: consistencyFindings.explanation,
      createdAt: consistencyFindings.createdAt,
    })
    .from(consistencyFindings)
    .innerJoin(mine, sql`${mine.id} = any(${consistencyFindings.ruleVersionIds})`)
    .innerJoin(
      other,
      and(sql`${other.id} = any(${consistencyFindings.ruleVersionIds})`, ne(other.id, mine.id)),
    )
    .innerJoin(otherRule, eq(otherRule.id, other.ruleId))
    .leftJoin(projects, and(eq(otherRule.scopeType, "project"), eq(projects.id, otherRule.scopeId)))
    .leftJoin(
      repositories,
      and(eq(otherRule.scopeType, "repository"), eq(repositories.id, otherRule.scopeId)),
    )
    .where(
      and(
        eq(consistencyFindings.kind, "rule_rule"),
        isNull(consistencyFindings.resolvedAt),
        inArray(mine.ruleId, ruleIds),
      ),
    )
    .orderBy(consistencyFindings.createdAt, consistencyFindings.id);
}
