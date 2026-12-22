import { Inject, Injectable } from "@nestjs/common";
import type {
  PageMeta,
  RoleAssignment,
  RoleAssignmentInput,
  User,
  UserListQuery,
  UserUpdateInput,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  identityRepo,
  isUniqueViolation,
  type DbClient,
  type EventType,
  type Tx,
} from "@issue-pilot/db";
import { assertKeepsTenantAdmin } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import { actorOf } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";
import { toRoleAssignment, toUser } from "./mappers.js";
import { UserLifecycleHooks } from "./user-lifecycle.hooks.js";

const DUPLICATE_ASSIGNMENT = "Esta pessoa já tem este papel neste escopo.";

@Injectable()
export class UserService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    private readonly hooks: UserLifecycleHooks,
  ) {}

  async list(auth: UserAuth, query: UserListQuery): Promise<{ data: User[]; meta: PageMeta }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { rows, total } = await identityRepo.listUsers(tx, query);
      const assignments = await identityRepo.listAssignmentsForUsers(
        tx,
        rows.map((u) => u.id),
      );
      return {
        data: rows.map((u) =>
          toUser(
            u,
            assignments.filter((a) => a.userId === u.id),
          ),
        ),
        meta: { page: query.page, pageSize: query.pageSize, total },
      };
    });
  }

  /**
   * PATCH /users/{id}: desativar ou reativar, com a mudança auditada. Desativar solta a conta do Jira da pessoa,
   * para outra poder vinculá-la: o Admin não desfaz vínculo de ninguém (ADR-0016).
   */
  async update(auth: UserAuth, userId: string, input: UserUpdateInput): Promise<User> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await identityRepo.lockUser(tx, userId);
      if (!current) throw ApiError.notFound("Usuário não encontrado.");

      const event = (eventType: EventType, extra: Record<string, string> = {}) =>
        appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType,
          actorType: "user",
          actorId: auth.userId,
          payload: { userId, ...extra },
        });

      if (input.status && input.status !== current.status) {
        if (input.status === "deactivated") {
          assertKeepsTenantAdmin(await identityRepo.listTenantAdminSeats(tx), {
            deactivateUserId: userId,
          });
          await identityRepo.updateUser(tx, userId, { status: "deactivated" });
          await this.hooks.userDeactivated(tx, { tenantId: auth.tenantId, userId }, actorOf(auth));
          if (current.issueTrackerAccountId !== null) {
            await identityRepo.clearTrackerAccount(tx, userId, { disableAutoLink: false });
            await event("user.issue_tracker_account_unlinked", {
              provider: "jira",
              reason: "user_deactivated",
            });
          }
          await event("user.deactivated");
        } else {
          await identityRepo.updateUser(tx, userId, { status: "active" });
          await event("user.reactivated");
        }
      }

      const updated = await identityRepo.findUserById(tx, userId);
      const assignments = await identityRepo.listAssignmentsForUsers(tx, [userId]);
      return toUser(updated!, assignments);
    });
  }

  async assignRole(
    auth: UserAuth,
    userId: string,
    input: RoleAssignmentInput,
  ): Promise<RoleAssignment> {
    try {
      return await this.db.withTenant(auth.tenantId, async (tx) => {
        const user = await identityRepo.lockUser(tx, userId);
        if (!user) throw ApiError.notFound("Usuário não encontrado.");
        const projectId = input.projectId ?? null;
        await this.assertProjects(tx, projectId ? [projectId] : []);
        const role = await identityRepo.getRoleByKey(tx, input.roleKey);
        if (!role) throw ApiError.notFound("Papel não encontrado.");

        const assignmentId = uuidv7();
        await identityRepo.insertAssignment(tx, {
          id: assignmentId,
          tenantId: auth.tenantId,
          userId,
          roleId: role.id,
          projectId,
          createdBy: auth.userId,
        });
        await appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: "role.assigned",
          actorType: "user",
          actorId: auth.userId,
          projectId,
          payload: { userId, roleKey: role.key, projectId },
        });
        const created = await identityRepo.findAssignment(tx, assignmentId);
        return toRoleAssignment(created!);
      });
    } catch (error) {
      if (isUniqueViolation(error, "role_assignments_unique_scope"))
        throw ApiError.conflict(DUPLICATE_ASSIGNMENT);
      throw error;
    }
  }

  async unassignRole(auth: UserAuth, assignmentId: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const assignment = await identityRepo.findAssignment(tx, assignmentId);
      if (!assignment) throw ApiError.notFound("Atribuição não encontrada.");
      if (assignment.roleKey === "tenant_admin" && assignment.projectId === null) {
        assertKeepsTenantAdmin(await identityRepo.listTenantAdminSeats(tx), {
          removeAssignmentId: assignmentId,
        });
      }
      await identityRepo.deleteAssignment(tx, assignmentId);
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "role.unassigned",
        actorType: "user",
        actorId: auth.userId,
        projectId: assignment.projectId,
        payload: {
          userId: assignment.userId,
          roleKey: assignment.roleKey,
          projectId: assignment.projectId,
        },
      });
    });
  }

  /** Projetos inexistentes ou de outro tenant (invisíveis pelo RLS) → 404. */
  async assertProjects(tx: Tx, projectIds: string[]): Promise<void> {
    const unique = [...new Set(projectIds)];
    const found = await identityRepo.existingProjectIds(tx, unique);
    if (unique.some((id) => !found.has(id))) throw ApiError.notFound("Projeto não encontrado.");
  }
}
