// Checagem de consistência regra × regra (ADR-0007; feature 005). Roda no worker quando uma regra ativa
// ganha versão ou uma sugerida é aprovada, e na varredura diária das versões que ficaram sem conferir.
// O veredito vem do juiz (`@issue-pilot/ai`); aqui ficam o conjunto comparado, a gravação dos achados e o
// registro de consumo (`ai_usage_records`), numa só transação.
import type { AiUsage, RuleConsistencyJudge, RuleForJudgment } from "@issue-pilot/ai";
import {
  aiUsageRepo,
  consistencyFindingsRepo,
  rulesRepo,
  type DbClient,
  type RuleView,
} from "@issue-pilot/db";
import { rulesCanApplyTogether } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";

/** Candidatas por chamada ao modelo. */
export const RULE_CONSISTENCY_BATCH_SIZE = 50;

export interface RuleConsistencyDeps {
  db: DbClient;
  judge: RuleConsistencyJudge;
}

export type RuleConsistencyResult =
  | { status: "checked"; version: number; findings: number; calls: number }
  | {
      status: "skipped";
      /**
       * `not_active`: a regra não existe ou não está ativa. `already_checked`: a versão atual já foi
       * conferida. `stale`: a regra mudou durante o julgamento (a versão nova tem a própria checagem).
       */
      reason: "not_active" | "already_checked" | "stale";
    };

const forJudgment = (rule: RuleView): RuleForJudgment => ({
  ruleVersionId: rule.currentVersionId,
  title: rule.title,
  description: rule.description,
  category: rule.category,
  severity: rule.severity,
});

async function recordUsage(
  deps: RuleConsistencyDeps,
  tenantId: string,
  usages: readonly AiUsage[],
): Promise<void> {
  if (usages.length === 0) return;
  await deps.db.withTenant(tenantId, async (tx) => {
    for (const usage of usages) {
      await aiUsageRepo.insertAiUsage(tx, {
        id: uuidv7(),
        tenantId,
        operation: "consistency_check",
        ...usage,
      });
    }
  });
}

/**
 * Compara a versão atual da regra com as regras ativas que podem valer junto com ela e grava um
 * `consistency_findings` por conflito. Idempotente: versão já conferida não chama o modelo, e o único dos
 * achados abertos barra a repetição. Se o juiz falha, nada do veredito é gravado e a versão continua
 * pendente (o erro sobe para o job tentar de novo).
 */
export async function checkRuleConsistency(
  deps: RuleConsistencyDeps,
  input: { tenantId: string; ruleId: string },
): Promise<RuleConsistencyResult> {
  const { tenantId, ruleId } = input;

  type Loaded =
    | { skip: "not_active" | "already_checked" }
    | { skip: null; rule: RuleView; candidates: RuleView[] };
  const loaded = await deps.db.withTenant(tenantId, async (tx): Promise<Loaded> => {
    const rule = await rulesRepo.findRule(tx, ruleId);
    if (!rule || rule.status !== "active") return { skip: "not_active" };
    if ((rule.consistencyCheckedVersion ?? 0) >= rule.currentVersion) {
      return { skip: "already_checked" };
    }
    const active = await rulesRepo.listActiveRules(tx);
    const candidates = active.filter(
      (other) => other.id !== rule.id && rulesCanApplyTogether(rule, other),
    );
    return { skip: null, rule, candidates };
  });
  if (loaded.skip !== null) return { status: "skipped", reason: loaded.skip };
  const { rule, candidates } = loaded;

  // As chamadas ao modelo ficam fora de transação: nenhuma conexão do banco espera pela rede.
  const subject = forJudgment(rule);
  const usages: AiUsage[] = [];
  const conflicts: Array<{ ruleVersionId: string; explanation: string }> = [];
  try {
    for (let i = 0; i < candidates.length; i += RULE_CONSISTENCY_BATCH_SIZE) {
      const batch = candidates.slice(i, i + RULE_CONSISTENCY_BATCH_SIZE);
      const verdict = await deps.judge.judge({ subject, candidates: batch.map(forJudgment) });
      usages.push(verdict.usage);
      conflicts.push(...verdict.conflicts);
    }
  } catch (error) {
    // Lotes que já responderam foram consumidos: o consumo é registrado mesmo sem veredito completo.
    await recordUsage(deps, tenantId, usages);
    throw error;
  }

  return deps.db.withTenant(tenantId, async (tx): Promise<RuleConsistencyResult> => {
    for (const usage of usages) {
      await aiUsageRepo.insertAiUsage(tx, {
        id: uuidv7(),
        tenantId,
        operation: "consistency_check",
        ...usage,
      });
    }
    // A regra pode ter mudado enquanto o modelo respondia: o veredito vale só para a versão julgada.
    const current = await rulesRepo.findRule(tx, ruleId);
    if (
      !current ||
      current.status !== "active" ||
      current.currentVersionId !== rule.currentVersionId
    ) {
      return { status: "skipped", reason: "stale" };
    }
    const stillActive = new Set(
      (await rulesRepo.listActiveRules(tx)).map((other) => other.currentVersionId),
    );
    let findings = 0;
    for (const conflict of conflicts) {
      // Candidata que mudou ou deixou de valer durante o julgamento: a checagem dela trata do par.
      if (!stillActive.has(conflict.ruleVersionId)) continue;
      const inserted = await consistencyFindingsRepo.insertFinding(tx, {
        id: uuidv7(),
        tenantId,
        kind: "rule_rule",
        ruleVersionIds: [rule.currentVersionId, conflict.ruleVersionId],
        explanation: conflict.explanation,
      });
      if (inserted) findings += 1;
    }
    await rulesRepo.markConsistencyChecked(tx, ruleId, rule.currentVersion);
    return { status: "checked", version: rule.currentVersion, findings, calls: usages.length };
  });
}
