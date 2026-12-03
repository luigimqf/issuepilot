import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from "@nestjs/common";
import {
  roleAssignmentInputSchema,
  userListQuerySchema,
  userUpdateInputSchema,
  type PageMeta,
  type RoleAssignment,
  type RoleAssignmentInput,
  type User,
  type UserListQuery,
  type UserUpdateInput,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { UserService } from "./users.service.js";

@Controller()
export class UsersController {
  constructor(private readonly users: UserService) {}

  /** GET /users (listUsers). */
  @Get("users")
  @RequirePermission("users.manage")
  list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(userListQuerySchema)) query: UserListQuery,
  ): Promise<{ data: User[]; meta: PageMeta }> {
    return this.users.list(auth, query);
  }

  /** PATCH /users/{userId} (updateUser). */
  @Patch("users/:userId")
  @RequirePermission("users.manage")
  update(
    @CurrentAuth() auth: UserAuth,
    @Param("userId", uuidParam) userId: string,
    @Body(new ZodPipe(userUpdateInputSchema)) input: UserUpdateInput,
  ): Promise<User> {
    return this.users.update(auth, userId, input);
  }

  /** POST /users/{userId}/role-assignments (assignRole). */
  @Post("users/:userId/role-assignments")
  @RequirePermission("users.manage")
  assignRole(
    @CurrentAuth() auth: UserAuth,
    @Param("userId", uuidParam) userId: string,
    @Body(new ZodPipe(roleAssignmentInputSchema)) input: RoleAssignmentInput,
  ): Promise<RoleAssignment> {
    return this.users.assignRole(auth, userId, input);
  }

  /** DELETE /role-assignments/{assignmentId} (unassignRole). */
  @Delete("role-assignments/:assignmentId")
  @HttpCode(204)
  @RequirePermission("users.manage")
  unassignRole(
    @CurrentAuth() auth: UserAuth,
    @Param("assignmentId", uuidParam) assignmentId: string,
  ): Promise<void> {
    return this.users.unassignRole(auth, assignmentId);
  }
}
