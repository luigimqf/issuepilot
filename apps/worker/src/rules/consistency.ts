// Fila `rules` (feature 005; ADR-0007): checagem de consistência regra × regra.
// - `rules.consistency.check`: a API enfileira depois do commit de uma versão nova ou de uma aprovação.
// - `rules.consistency.sweep`: diário; reenfileira as regras ativas cuja versão atual ficou sem conferir
//   (Redis fora na hora de enfileirar, ou Claude API fora nas três tentativas).
import type { RuleConsistencyJudge } from "@issue-pilot/ai";
import { rulesRepo, type DbClient } from "@issue-pilot/db";
import {
  RULE_CONSISTENCY_MAX_FAILURES,
  type ClaudeMdRuleJobData,
  type RuleConsistencyJobData,
} from "@issue-pilot/domain";
import { checkRuleConsistency, type RuleConsistencyResult } from "@issue-pilot/rules";
import { log } from "../logger.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Nunca a mensagem: erros do banco trazem parâmetros da consulta, e os do modelo podem trazer conteúdo. De um
 * `AggregateError` (falha do juiz e ao gravar o consumo), os nomes de cada um.
 */
export const errorName = (error: unknown): string => {
  if (error instanceof AggregateError) {
    return `AggregateError(${error.errors.map((inner) => errorName(inner)).join(", ")})`;
  }
  return error instanceof Error ? error.name : "erro";
};

/** Dados do job vêm do Redis: conferidos antes de usar. */
function parseJob(data: unknown): RuleConsistencyJobData {
  const job = (data ?? {}) as Partial<RuleConsistencyJobData>;
  if (
    typeof job.tenantId !== "string" ||
    !UUID.test(job.tenantId) ||
    typeof job.ruleId !== "string" ||
    !UUID.test(job.ruleId) ||
    !Number.isInteger(job.version)
  ) {
    throw new Error("Job de consistência com dados inválidos.");
  }
  return { tenantId: job.tenantId, ruleId: job.ruleId, version: job.version as number };
}

export interface RuleConsistencyCheckDeps {
  db: DbClient;
  ruleConsistency: RuleConsistencyJudge;
  /**
   * Enfileira `claude_md.consistency.check` para a regra (feature 008): a versão conferida aqui também é
   * comparada com o `CLAUDE.md` dos repositórios em que a regra vale. Vale também para a versão que desiste do
   * regra × regra (teto de respostas inutilizáveis): as duas comparações são independentes.
   */
  enqueueClaudeMdConsistency: (job: ClaudeMdRuleJobData) => Promise<void>;
}

/** Confere a versão atual da regra. Falha do juiz sobe para o BullMQ tentar de novo. */
export async function processRuleConsistencyCheck(
  deps: RuleConsistencyCheckDeps,
  data: unknown,
): Promise<RuleConsistencyResult> {
  const job = parseJob(data);
  // Versão que chegou ao teto de falhas nesta tentativa (acontece uma vez por versão).
  let gaveUpVersion: number | null = null;
  try {
    const result = await checkRuleConsistency(
      {
        db: deps.db,
        judge: deps.ruleConsistency,
        onGaveUp: (info) => {
          gaveUpVersion = info.version;
          log("warn", "checagem de consistência suspensa: respostas do modelo inutilizáveis", {
            ...info,
            maxFailures: RULE_CONSISTENCY_MAX_FAILURES,
          });
        },
      },
      { tenantId: job.tenantId, ruleId: job.ruleId },
    );
    log("info", "consistência da regra conferida", {
      tenantId: job.tenantId,
      ruleId: job.ruleId,
      ...result,
    });
    if (result.status === "checked") await enqueueClaudeMdCheck(deps, job, result.version);
    return result;
  } catch (error) {
    log("error", "falha na checagem de consistência da regra", {
      tenantId: job.tenantId,
      ruleId: job.ruleId,
      error: errorName(error),
    });
    // O regra × regra não será mais tentado para esta versão: a comparação com o `CLAUDE.md` não espera por ele.
    if (gaveUpVersion !== null) await enqueueClaudeMdCheck(deps, job, gaveUpVersion);
    throw error;
  }
}

/**
 * A checagem regra × regra já está gravada: falha ao enfileirar a do `CLAUDE.md` só loga (a comparação volta
 * quando o arquivo ou a regra mudar de novo).
 */
async function enqueueClaudeMdCheck(
  deps: RuleConsistencyCheckDeps,
  job: RuleConsistencyJobData,
  version: number,
): Promise<void> {
  try {
    await deps.enqueueClaudeMdConsistency({ tenantId: job.tenantId, ruleId: job.ruleId, version });
  } catch (error) {
    log("error", "falha ao enfileirar a checagem do CLAUDE.md para a regra", {
      tenantId: job.tenantId,
      ruleId: job.ruleId,
      error: errorName(error),
    });
  }
}

export interface RuleConsistencySweepDeps {
  db: DbClient;
  /** Enfileira `rules.consistency.check` (o id do job é por regra e versão: o repetido é ignorado). */
  enqueueRuleConsistency: (job: RuleConsistencyJobData) => Promise<void>;
}

export interface RuleConsistencySweepSummary {
  tenants: number;
  enqueued: number;
  errors: number;
}

/**
 * Reenfileira, tenant a tenant, as regras ativas com versão pendente, menos as que chegaram ao teto de
 * respostas inutilizáveis do modelo. A lista de tenants vem de uma função definer que devolve só ids. Falha
 * num tenant não interrompe os outros.
 */
export async function sweepPendingRuleConsistency(
  deps: RuleConsistencySweepDeps,
  onError: (tenantId: string, error: unknown) => void = () => {},
): Promise<RuleConsistencySweepSummary> {
  const tenantIds = await deps.db.listTenantsWithPendingRuleConsistency(
    RULE_CONSISTENCY_MAX_FAILURES,
  );
  const summary: RuleConsistencySweepSummary = {
    tenants: tenantIds.length,
    enqueued: 0,
    errors: 0,
  };
  for (const tenantId of tenantIds) {
    try {
      const pending = await deps.db.withTenant(tenantId, (tx) =>
        rulesRepo.listRulesPendingConsistency(tx, RULE_CONSISTENCY_MAX_FAILURES),
      );
      for (const { ruleId, version } of pending) {
        await deps.enqueueRuleConsistency({ tenantId, ruleId, version });
        summary.enqueued += 1;
      }
    } catch (error) {
      summary.errors += 1;
      onError(tenantId, error);
    }
  }
  return summary;
}
