// Regras de identidade sem I/O: último Tenant Admin, slug, convite, limite de iterações.
import { DomainError } from "../errors.js";

/** Uma atribuição de `tenant_admin` no tenant inteiro (sem projeto). */
export interface TenantAdminSeat {
  assignmentId: string;
  userId: string;
  userActive: boolean;
}

export type TenantAdminChange = { removeAssignmentId: string } | { deactivateUserId: string };

/**
 * O tenant precisa ter pelo menos um Tenant Admin ativo no tenant inteiro.
 * Lança `LAST_TENANT_ADMIN` se a mudança deixaria o tenant sem nenhum.
 */
export function assertKeepsTenantAdmin(
  seats: readonly TenantAdminSeat[],
  change: TenantAdminChange,
): void {
  const affected = seats.some((seat) =>
    "removeAssignmentId" in change
      ? seat.assignmentId === change.removeAssignmentId
      : seat.userId === change.deactivateUserId,
  );
  if (!affected) return;

  const remaining = seats.filter(
    (seat) =>
      seat.userActive &&
      ("removeAssignmentId" in change
        ? seat.assignmentId !== change.removeAssignmentId
        : seat.userId !== change.deactivateUserId),
  );
  if (remaining.length === 0) {
    throw new DomainError("LAST_TENANT_ADMIN", "O tenant precisa ter pelo menos um Tenant Admin.");
  }
}

export const SLUG_REGEX = /^[a-z0-9-]{2,40}$/;

export function isValidSlug(slug: string): boolean {
  return SLUG_REGEX.test(slug);
}

export const INVITATION_TTL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export function invitationExpiresAt(createdAt: Date): Date {
  return new Date(createdAt.getTime() + INVITATION_TTL_DAYS * DAY_MS);
}

/** Expirado a partir do instante `expiresAt` (inclusive). */
export function isInvitationExpired(expiresAt: Date, now: Date): boolean {
  return now.getTime() >= expiresAt.getTime();
}

export const GATE_ITERATION_LIMIT = { min: 1, max: 10, default: 3 } as const;

export function isValidGateIterationLimit(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= GATE_ITERATION_LIMIT.min &&
    value <= GATE_ITERATION_LIMIT.max
  );
}
