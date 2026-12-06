import { Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { can, hasAccessToProject } from "@issue-pilot/domain";
import { ApiError } from "../errors/api-error.js";
import type { AuthenticatedRequest } from "./auth.types.js";
import { PERMISSION_KEY, type PermissionRequirement } from "./decorators.js";

/**
 * RBAC com escopo de projeto (`x-permission` do contrato). Roda depois do AuthGuard.
 * Projeto que o usuário nem enxerga → 404 (como recurso de outro tenant); enxerga mas sem a permissão → 403.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requirement = this.reflector.getAllAndOverride<PermissionRequirement | undefined>(
      PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requirement) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = request.auth;
    if (auth?.kind !== "user") throw ApiError.forbidden();

    if (requirement.anyScope) {
      if (auth.permissions.some((p) => p.permission === requirement.permission)) return true;
      throw ApiError.forbidden();
    }

    const projectId = requirement.projectParam
      ? request.params[requirement.projectParam]
      : undefined;
    if (can(auth.permissions, requirement.permission, projectId)) return true;
    if (projectId && !hasAccessToProject(auth.permissions, projectId)) throw ApiError.notFound();
    throw ApiError.forbidden();
  }
}
