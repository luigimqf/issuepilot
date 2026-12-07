"use server";

import type {
  Repository,
  Rule,
  RuleCategory,
  RuleDecisionAction,
  RuleSeverity,
  RuleVersion,
  ScopeType,
} from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";

export interface ActionFailure {
  ok: false;
  code: string;
  message: string;
  /** Erros de validação por campo da API (`title`, `description`, `scopeId`…), um texto por campo. */
  fields?: Record<string, string>;
}
export type ActionResult<T = object> = ({ ok: true } & T) | ActionFailure;

export interface RuleFormInput {
  title: string;
  description: string;
  category: RuleCategory;
  severity: RuleSeverity;
  scopeType: ScopeType;
  /** Projeto ou repositório; nulo no escopo da empresa. */
  scopeId: string | null;
}

const PATH = "/regras";

/** Chama a API com a sessão do usuário; erros voltam com a mensagem em pt-BR do contrato. */
async function call<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ ok: true; data: T } | ActionFailure> {
  const result = await apiFetch<T>(path, init);
  if (result.ok) {
    if (init.method) revalidatePath(PATH);
    return { ok: true, data: result.data };
  }
  // Todos os campos com erro (título e descrição vazios aparecem juntos); o primeiro texto de cada campo.
  const fields: Record<string, string> = {};
  for (const detail of result.error.details ?? []) {
    if (detail.field && detail.message && !(detail.field in fields)) {
      fields[detail.field] = detail.message;
    }
  }
  return {
    ok: false,
    code: result.error.code,
    message: result.error.message,
    ...(Object.keys(fields).length > 0 ? { fields } : {}),
  };
}

export async function createRuleAction(input: RuleFormInput): Promise<ActionResult> {
  const result = await call<Rule>("/rules", { method: "POST", body: input });
  return result.ok ? { ok: true } : result;
}

/** Devolve a versão atual: se não subiu, nada mudou. */
export async function updateRuleAction(
  ruleId: string,
  input: RuleFormInput,
): Promise<ActionResult<{ version: number }>> {
  const result = await call<Rule>(`/rules/${encodeURIComponent(ruleId)}`, {
    method: "PATCH",
    body: input,
  });
  return result.ok ? { ok: true, version: result.data.currentVersion } : result;
}

export async function decideRuleAction(
  ruleId: string,
  action: RuleDecisionAction,
): Promise<ActionResult> {
  const result = await call<Rule>(`/rules/${encodeURIComponent(ruleId)}/decision`, {
    method: "POST",
    body: { action },
  });
  return result.ok ? { ok: true } : result;
}

/** Histórico da regra, da versão mais nova para a mais antiga. */
export async function listRuleVersionsAction(
  ruleId: string,
): Promise<ActionResult<{ data: RuleVersion[] }>> {
  const result = await call<{ data: RuleVersion[] }>(
    `/rules/${encodeURIComponent(ruleId)}/versions`,
  );
  return result.ok ? { ok: true, data: result.data.data } : result;
}

/** Repositórios vinculados ao projeto, para o escopo de repositório do formulário. */
export async function listProjectRepositoriesAction(
  projectId: string,
): Promise<ActionResult<{ data: Array<{ id: string; fullName: string }> }>> {
  const result = await call<{ data: Repository[] }>(
    `/projects/${encodeURIComponent(projectId)}/repositories`,
  );
  if (!result.ok) return result;
  return { ok: true, data: result.data.data.map(({ id, fullName }) => ({ id, fullName })) };
}
