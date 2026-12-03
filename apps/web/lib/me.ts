import "server-only";
import { cache } from "react";
import type { Me } from "@issue-pilot/contracts";
import { apiFetch } from "./api";
import { getSessionToken } from "./session";

export type MeResult =
  | { kind: "anonymous" }
  | { kind: "ok"; me: Me }
  | { kind: "no-tenant"; message: string }
  | { kind: "expired"; message: string }
  | { kind: "forbidden"; message: string };

/** GET /me uma vez por requisição: decide entre console, página "sem tenant" e login. */
export const loadMe = cache(async (): Promise<MeResult> => {
  if (!(await getSessionToken())) return { kind: "anonymous" };
  const result = await apiFetch<Me>("/me");
  if (result.ok) return { kind: "ok", me: result.data };
  if (result.status === 401) return { kind: "anonymous" };
  if (result.error.code === "NO_TENANT")
    return { kind: "no-tenant", message: result.error.message };
  if (result.error.code === "INVITATION_EXPIRED")
    return { kind: "expired", message: result.error.message };
  if (result.status === 403) return { kind: "forbidden", message: result.error.message };
  throw new Error(`GET /me falhou (HTTP ${result.status}).`);
});
