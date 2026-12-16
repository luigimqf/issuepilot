// Acesso a dados de identidade (feature 001). Toda função recebe a transação de `withTenant`
// (ou de `withPlatform`, nas de plataforma): o RLS garante o tenant; as funções nunca o recebem do cliente.
import { and, asc, count, eq, ilike, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../client.js";
import {
  invitations,
  projects,
  roleAssignments,
  roles,
  tenants,
  users,
  type InvitationRole,
} from "../schema/identity.js";

export type TenantRow = typeof tenants.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type RoleRow = typeof roles.$inferSelect;
export type InvitationRow = typeof invitations.$inferSelect;
export type RoleKey = RoleRow["key"];
export type { InvitationRole };

export interface AssignmentRow {
  id: string;
  userId: string;
  roleId: string;
  roleKey: RoleKey;
  permissions: string[];
  projectId: string | null;
}

// ───────────── Tenant ─────────────

export async function getTenant(tx: Tx, tenantId: string): Promise<TenantRow | null> {
  const [row] = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
  return row ?? null;
}

export type TenantSettingsPatch = Partial<
  Pick<TenantRow, "gateIterationLimit" | "scopeChangeApprover" | "onboardingStep">
>;

export async function updateTenantSettings(
  tx: Tx,
  tenantId: string,
  patch: TenantSettingsPatch,
): Promise<TenantRow> {
  const [row] = await tx
    .update(tenants)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(tenants.id, tenantId))
    .returning();
  return row!;
}

// ───────────── Plataforma (withPlatform) ─────────────

export async function listTenants(
  tx: Tx,
  page: { page: number; pageSize: number },
): Promise<{ rows: TenantRow[]; total: number }> {
  const rows = await tx
    .select()
    .from(tenants)
    .orderBy(asc(tenants.createdAt), asc(tenants.id))
    .limit(page.pageSize)
    .offset((page.page - 1) * page.pageSize);
  const [{ total } = { total: 0 }] = await tx.select({ total: count() }).from(tenants);
  return { rows, total };
}

export async function slugInUse(tx: Tx, slug: string): Promise<boolean> {
  const rows = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug));
  return rows.length > 0;
}

/** Tenant pelo slug (transação de `withPlatform`: scripts de operação e de desenvolvimento). */
export async function findTenantBySlug(tx: Tx, slug: string): Promise<TenantRow | null> {
  const [row] = await tx.select().from(tenants).where(eq(tenants.slug, slug));
  return row ?? null;
}

export async function insertTenant(
  tx: Tx,
  values: { id: string; name: string; slug: string; workosOrganizationId: string },
): Promise<TenantRow> {
  const [row] = await tx.insert(tenants).values(values).returning();
  return row!;
}

export async function updateTenantStatus(
  tx: Tx,
  tenantId: string,
  status: TenantRow["status"],
): Promise<{ before: TenantRow; after: TenantRow } | null> {
  const [before] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for("update");
  if (!before) return null;
  const [after] = await tx
    .update(tenants)
    .set({ status, updatedAt: new Date() })
    .where(eq(tenants.id, tenantId))
    .returning();
  return { before, after: after! };
}

// ───────────── Papéis ─────────────

export async function insertRoles(
  tx: Tx,
  values: Array<{
    id: string;
    tenantId: string;
    key: RoleKey;
    name: string;
    permissions: readonly string[];
  }>,
): Promise<void> {
  await tx
    .insert(roles)
    .values(values.map((v) => ({ ...v, permissions: [...v.permissions], isSystem: true })));
}

export async function listRoles(tx: Tx): Promise<RoleRow[]> {
  // Ordem da matriz do PRD: a ordem do enum role_key.
  return tx.select().from(roles).orderBy(asc(roles.key));
}

export async function getRoleByKey(tx: Tx, key: RoleKey): Promise<RoleRow | null> {
  const [row] = await tx.select().from(roles).where(eq(roles.key, key));
  return row ?? null;
}

// ───────────── Usuários ─────────────

export async function findUserById(tx: Tx, userId: string): Promise<UserRow | null> {
  const [row] = await tx.select().from(users).where(eq(users.id, userId));
  return row ?? null;
}

export async function findUserByEmail(tx: Tx, email: string): Promise<UserRow | null> {
  const [row] = await tx.select().from(users).where(eq(users.email, email));
  return row ?? null;
}

export async function findUserByWorkosId(tx: Tx, workosUserId: string): Promise<UserRow | null> {
  const [row] = await tx.select().from(users).where(eq(users.workosUserId, workosUserId));
  return row ?? null;
}

export async function insertUser(
  tx: Tx,
  values: { id: string; tenantId: string; workosUserId: string; email: string; name: string },
): Promise<UserRow> {
  const [row] = await tx
    .insert(users)
    .values({ ...values, lastLoginAt: new Date() })
    .returning();
  return row!;
}

export async function listUsers(
  tx: Tx,
  query: { q?: string; page: number; pageSize: number },
): Promise<{ rows: UserRow[]; total: number }> {
  let where: SQL | undefined;
  if (query.q) {
    const pattern = `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where = or(ilike(users.name, pattern), ilike(users.email, pattern));
  }
  const rows = await tx
    .select()
    .from(users)
    .where(where)
    .orderBy(asc(users.name), asc(users.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  const [{ total } = { total: 0 }] = await tx.select({ total: count() }).from(users).where(where);
  return { rows, total };
}

/** Usuários pelos ids (responsáveis de uma lista de tarefas, lidos de uma vez). */
export async function listUsersByIds(tx: Tx, userIds: readonly string[]): Promise<UserRow[]> {
  if (userIds.length === 0) return [];
  return tx
    .select()
    .from(users)
    .where(inArray(users.id, [...userIds]));
}

/** Usuário ativo com esta conta do issue tracker (feature 010). */
export async function findUserByTrackerAccount(tx: Tx, accountId: string): Promise<UserRow | null> {
  const [row] = await tx
    .select()
    .from(users)
    .where(and(eq(users.issueTrackerAccountId, accountId), eq(users.status, "active")));
  return row ?? null;
}

/**
 * Vínculo por e-mail, feito pelo sistema: o usuário ativo com este e-mail, ainda sem conta do tracker e que não
 * desvinculou a própria conta, recebe a conta. Devolve o usuário vinculado; nulo se ninguém foi vinculado
 * (inclusive quando a conta já é de outro usuário). Uma corrida com o vínculo feito no console pode violar
 * `users_tracker_account_key`: quem chama trata.
 */
export async function linkTrackerAccount(
  tx: Tx,
  input: { accountId: string; accountName: string; email: string },
): Promise<UserRow | null> {
  const owner = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.issueTrackerAccountId, input.accountId));
  if (owner.length > 0) return null;
  const [row] = await tx
    .update(users)
    .set({
      issueTrackerAccountId: input.accountId,
      issueTrackerAccountName: input.accountName,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(users.email, input.email),
        eq(users.status, "active"),
        isNull(users.issueTrackerAccountId),
        isNull(users.issueTrackerAutoLinkDisabledAt),
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Conta vinculada pelo próprio usuário (feature 016): substitui a anterior e o devolve ao vínculo automático.
 * Conta de outro usuário do tenant viola `users_tracker_account_key`.
 */
export async function setTrackerAccount(
  tx: Tx,
  userId: string,
  account: { accountId: string; accountName: string },
): Promise<UserRow | null> {
  return updateUser(tx, userId, {
    issueTrackerAccountId: account.accountId,
    issueTrackerAccountName: account.accountName,
    issueTrackerAutoLinkDisabledAt: null,
  });
}

/** Solta a conta. `disableAutoLink`: foi a própria pessoa, e o vínculo por e-mail deixa de valer para ela. */
export async function clearTrackerAccount(
  tx: Tx,
  userId: string,
  options: { disableAutoLink: boolean },
): Promise<UserRow | null> {
  return updateUser(tx, userId, {
    issueTrackerAccountId: null,
    issueTrackerAccountName: null,
    ...(options.disableAutoLink ? { issueTrackerAutoLinkDisabledAt: new Date() } : {}),
  });
}

/** Marca um passo informativo como feito; repetir não muda nada. */
export async function acknowledgeFirstStep(
  tx: Tx,
  userId: string,
  step: string,
): Promise<UserRow | null> {
  await tx
    .update(users)
    .set({
      firstStepsAcknowledged: sql`array_append(${users.firstStepsAcknowledged}, ${step})`,
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, userId), sql`not (${step} = any(${users.firstStepsAcknowledged}))`));
  return findUserById(tx, userId);
}

/** Dispensa os primeiros passos; a data é a da primeira vez. */
export async function dismissFirstSteps(tx: Tx, userId: string): Promise<UserRow | null> {
  await tx
    .update(users)
    .set({ firstStepsDismissedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(users.id, userId), isNull(users.firstStepsDismissedAt)));
  return findUserById(tx, userId);
}

export type UserPatch = Partial<
  Pick<
    UserRow,
    | "status"
    | "issueTrackerAccountId"
    | "issueTrackerAccountName"
    | "issueTrackerAutoLinkDisabledAt"
    | "lastLoginAt"
  >
>;

export async function updateUser(
  tx: Tx,
  userId: string,
  patch: UserPatch,
): Promise<UserRow | null> {
  const [row] = await tx
    .update(users)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(users.id, userId))
    .returning();
  return row ?? null;
}

/** Bloqueia a linha do usuário até o fim da transação (mudanças concorrentes de status/papéis). */
export async function lockUser(tx: Tx, userId: string): Promise<UserRow | null> {
  const [row] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
  return row ?? null;
}

// ───────────── Atribuições de papel ─────────────

const assignmentColumns = {
  id: roleAssignments.id,
  userId: roleAssignments.userId,
  roleId: roleAssignments.roleId,
  roleKey: roles.key,
  permissions: roles.permissions,
  projectId: roleAssignments.projectId,
};

export async function listAssignmentsForUsers(tx: Tx, userIds: string[]): Promise<AssignmentRow[]> {
  if (userIds.length === 0) return [];
  return tx
    .select(assignmentColumns)
    .from(roleAssignments)
    .innerJoin(
      roles,
      and(eq(roles.tenantId, roleAssignments.tenantId), eq(roles.id, roleAssignments.roleId)),
    )
    .where(inArray(roleAssignments.userId, userIds))
    .orderBy(asc(roles.key), asc(roleAssignments.createdAt));
}

export async function findAssignment(tx: Tx, assignmentId: string): Promise<AssignmentRow | null> {
  const [row] = await tx
    .select(assignmentColumns)
    .from(roleAssignments)
    .innerJoin(
      roles,
      and(eq(roles.tenantId, roleAssignments.tenantId), eq(roles.id, roleAssignments.roleId)),
    )
    .where(eq(roleAssignments.id, assignmentId));
  return row ?? null;
}

export async function insertAssignment(
  tx: Tx,
  values: {
    id: string;
    tenantId: string;
    userId: string;
    roleId: string;
    projectId: string | null;
    createdBy: string;
  },
): Promise<void> {
  await tx.insert(roleAssignments).values(values);
}

export async function deleteAssignment(tx: Tx, assignmentId: string): Promise<void> {
  await tx.delete(roleAssignments).where(eq(roleAssignments.id, assignmentId));
}

/**
 * Atribuições de `tenant_admin` no tenant inteiro, com o status do usuário.
 * Bloqueia as linhas (FOR UPDATE) para que duas remoções simultâneas não deixem o tenant sem admin.
 */
export async function listTenantAdminSeats(
  tx: Tx,
): Promise<Array<{ assignmentId: string; userId: string; userActive: boolean }>> {
  const rows = await tx
    .select({
      assignmentId: roleAssignments.id,
      userId: roleAssignments.userId,
      status: users.status,
    })
    .from(roleAssignments)
    .innerJoin(
      roles,
      and(eq(roles.tenantId, roleAssignments.tenantId), eq(roles.id, roleAssignments.roleId)),
    )
    .innerJoin(
      users,
      and(eq(users.tenantId, roleAssignments.tenantId), eq(users.id, roleAssignments.userId)),
    )
    .where(and(eq(roles.key, "tenant_admin"), isNull(roleAssignments.projectId)))
    .for("update", { of: [roleAssignments, users] });
  return rows.map((r) => ({
    assignmentId: r.assignmentId,
    userId: r.userId,
    userActive: r.status === "active",
  }));
}

// ───────────── Projetos (só o necessário para atribuições; API na feature 003) ─────────────

export async function existingProjectIds(tx: Tx, projectIds: string[]): Promise<Set<string>> {
  if (projectIds.length === 0) return new Set();
  const rows = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(inArray(projects.id, projectIds));
  return new Set(rows.map((r) => r.id));
}

// ───────────── Convites ─────────────

/** Status efetivo: pendente vencido aparece como `expired`, mesmo antes de ser marcado. */
const effectiveStatus = sql<InvitationRow["status"]>`case
  when ${invitations.status} = 'pending' and ${invitations.expiresAt} <= now() then 'expired'
  else ${invitations.status} end`;

export async function listInvitations(
  tx: Tx,
  status?: InvitationRow["status"],
): Promise<InvitationRow[]> {
  const rows = await tx
    .select({
      id: invitations.id,
      tenantId: invitations.tenantId,
      email: invitations.email,
      roles: invitations.roles,
      workosInvitationId: invitations.workosInvitationId,
      status: effectiveStatus,
      invitedBy: invitations.invitedBy,
      expiresAt: invitations.expiresAt,
      createdAt: invitations.createdAt,
      updatedAt: invitations.updatedAt,
    })
    .from(invitations)
    .where(status ? sql`${effectiveStatus} = ${status}` : undefined)
    .orderBy(sql`${invitations.createdAt} desc`, asc(invitations.id));
  return rows;
}

export async function findInvitation(tx: Tx, invitationId: string): Promise<InvitationRow | null> {
  const [row] = await tx
    .select()
    .from(invitations)
    .where(eq(invitations.id, invitationId))
    .for("update");
  return row ?? null;
}

/** Convite `pending` (vencido ou não) para o e-mail, bloqueado para atualização. */
export async function findPendingInvitationByEmail(
  tx: Tx,
  email: string,
): Promise<InvitationRow | null> {
  const [row] = await tx
    .select()
    .from(invitations)
    .where(and(eq(invitations.email, email), eq(invitations.status, "pending")))
    .for("update");
  return row ?? null;
}

/** Último convite expirado (marcado ou vencido) para o e-mail, se houver. */
export async function hasExpiredInvitation(tx: Tx, email: string): Promise<boolean> {
  const rows = await tx
    .select({ id: invitations.id })
    .from(invitations)
    .where(
      and(
        eq(invitations.email, email),
        or(
          eq(invitations.status, "expired"),
          and(eq(invitations.status, "pending"), lte(invitations.expiresAt, sql`now()`)),
        ),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Marca como `expired` os convites pendentes vencidos do e-mail (libera o índice único de pendentes). */
export async function expireStaleInvitations(tx: Tx, email: string): Promise<void> {
  await tx
    .update(invitations)
    .set({ status: "expired", updatedAt: new Date() })
    .where(
      and(
        eq(invitations.email, email),
        eq(invitations.status, "pending"),
        lte(invitations.expiresAt, sql`now()`),
      ),
    );
}

export async function insertInvitation(
  tx: Tx,
  values: {
    id: string;
    tenantId: string;
    email: string;
    roles: InvitationRole[];
    invitedBy: string | null;
    expiresAt: Date;
    createdAt?: Date;
  },
): Promise<InvitationRow> {
  const [row] = await tx.insert(invitations).values(values).returning();
  return row!;
}

export async function updateInvitation(
  tx: Tx,
  invitationId: string,
  patch: Partial<Pick<InvitationRow, "status" | "workosInvitationId">>,
): Promise<InvitationRow> {
  const [row] = await tx
    .update(invitations)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(invitations.id, invitationId))
    .returning();
  return row!;
}
