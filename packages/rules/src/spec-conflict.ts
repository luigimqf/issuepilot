// Validação de conflito de um texto (spec ou feedback) com as regras da empresa (ADR-0007 e ADR-0014;
// feature 011). Roda no worker, a pedido da API, que espera o resultado: `POST /rule-conflict-checks` (a
// pré-checagem do `rule-guardian`) e `POST /issues/{issueKey}/spec/versions` (o `save_spec`).
// O veredito vem do juiz (`@issue-pilot/ai`); aqui ficam o que é comparado (as regras ativas que valem para o
// repositório, menos as `info`), o registro de consumo (`ai_usage_records`, sempre, numa transação própria) e
// o cache do veredito.
//
// Custo: sem regra efetiva não há chamada; o mesmo texto com as mesmas versões de regra reaproveita o veredito
// guardado, e é assim que a pré-checagem e o `save_spec` da mesma spec custam uma chamada só. O veredito
// continua sendo do servidor: o cache é escrito só aqui.
import { createHash } from "node:crypto";
import {
  AiOutputError,
  SPEC_CONFLICT_MAX_RULES,
  type AiUsage,
  type RuleForJudgment,
  type SpecConflict,
  type SpecConflictJudge,
} from "@issue-pilot/ai";
import {
  aiUsageRepo,
  issuesRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type RuleView,
} from "@issue-pilot/db";
import {
  redactSecrets,
  RULE_CONFLICT_CACHE_DEFAULT_TTL_SECONDS,
  type RuleConflictFinding,
  type RuleConflictJobData,
  type RuleConflictJobResult,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";

/** Regras por chamada ao modelo (o máximo que o juiz aceita). */
export const RULE_CONFLICT_BATCH_SIZE = SPEC_CONFLICT_MAX_RULES;

/** Onde o veredito fica guardado (o Redis do worker; um mapa nos testes). */
export interface RuleConflictCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export interface RuleConflictDeps {
  db: DbClient;
  judge: SpecConflictJudge;
  /** Sem cache, todo pedido é julgado. */
  cache?: RuleConflictCache;
  /** `RULE_CONFLICT_CACHE_TTL_SECONDS` (padrão: 30 minutos). */
  cacheTtlSeconds?: number;
  /** Falha ao ler ou gravar o cache (nunca recebe o conteúdo): o julgamento segue sem ele. */
  onCacheError?: (error: unknown) => void;
}

const forJudgment = (rule: RuleView): RuleForJudgment => ({
  ruleVersionId: rule.currentVersionId,
  title: rule.title,
  description: rule.description,
  category: rule.category,
  severity: rule.severity,
});

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/**
 * Chave do veredito: tenant, assunto, o texto já redigido e as versões das regras comparadas. O texto entra só
 * como hash (a chave não carrega conteúdo do tenant).
 */
export function ruleConflictCacheKey(input: {
  tenantId: string;
  subject: string;
  redactedText: string;
  ruleVersionIds: readonly string[];
}): string {
  const rules = sha256([...input.ruleVersionIds].sort().join(","));
  return `conflict:verdict:${input.tenantId}:${input.subject}:${sha256(input.redactedText)}:${rules}`;
}

async function recordUsage(
  db: DbClient,
  data: Pick<RuleConflictJobData, "tenantId" | "issueId">,
  usages: readonly AiUsage[],
): Promise<void> {
  if (usages.length === 0) return;
  await db.withTenant(data.tenantId, async (tx) => {
    for (const usage of usages) {
      await aiUsageRepo.insertAiUsage(tx, {
        id: uuidv7(),
        tenantId: data.tenantId,
        issueId: data.issueId,
        operation: "rule_conflict_check",
        ...usage,
      });
    }
  });
}

export async function checkRuleConflict(
  deps: RuleConflictDeps,
  data: RuleConflictJobData,
): Promise<RuleConflictJobResult> {
  const context = await deps.db.withTenant(data.tenantId, async (tx) => {
    const issue = await issuesRepo.findById(tx, data.issueId);
    const repository = await repositoriesRepo.findRepository(tx, data.repositoryId);
    // A API já conferiu; se algo sumiu ou não bate entre a requisição e o job, não há veredito a dar.
    if (!issue || !repository || repository.projectId !== issue.projectId) return null;
    const rules = await rulesRepo.listEffectiveRules(tx, repository);
    // Regra `info` é orientação: não entra no veredito nem é enviada ao modelo.
    return { rules: rules.filter((rule) => rule.severity !== "info") };
  });
  if (!context) return { status: "unavailable" };
  const { rules } = context;
  if (rules.length === 0) return { status: "ok", conflicts: [] };

  // Mesma varredura que o prompt faz: o juiz e a chave do cache veem o texto sem segredos.
  const text = redactSecrets(data.text.replace(/\r\n/g, "\n")).text;
  const byVersion = new Map(rules.map((rule) => [rule.currentVersionId, rule]));
  const toFindings = (conflicts: readonly SpecConflict[]): RuleConflictFinding[] =>
    conflicts.flatMap((conflict) => {
      const rule = byVersion.get(conflict.ruleVersionId);
      return rule
        ? [
            {
              ruleVersionId: rule.currentVersionId,
              ruleTitle: rule.title,
              ruleVersion: rule.currentVersion,
              severity: rule.severity,
              explanation: conflict.explanation,
            },
          ]
        : [];
    });

  const cacheKey = ruleConflictCacheKey({
    tenantId: data.tenantId,
    subject: data.subject,
    redactedText: text,
    ruleVersionIds: [...byVersion.keys()],
  });
  if (deps.cache) {
    try {
      const cached = await deps.cache.get(cacheKey);
      if (cached !== null) {
        return { status: "ok", conflicts: toFindings(JSON.parse(cached) as SpecConflict[]) };
      }
    } catch (error) {
      deps.onCacheError?.(error);
    }
  }

  const usages: AiUsage[] = [];
  const conflicts: SpecConflict[] = [];
  let judgeError: unknown = null;
  const candidates = rules.map(forJudgment);
  // Mais de um lote: o bloco do texto vai marcado para o cache de prompt (os lotes rodam em sequência).
  const cacheText = candidates.length > RULE_CONFLICT_BATCH_SIZE;
  try {
    for (let i = 0; i < candidates.length; i += RULE_CONFLICT_BATCH_SIZE) {
      const verdict = await deps.judge.judge({
        subject: data.subject,
        text,
        rules: candidates.slice(i, i + RULE_CONFLICT_BATCH_SIZE),
        cacheText,
      });
      usages.push(...verdict.usages);
      conflicts.push(...verdict.conflicts);
    }
  } catch (error) {
    judgeError = error;
    // A resposta descartada também foi cobrada.
    if (error instanceof AiOutputError) usages.push(...error.usages);
  }
  // O consumo de toda chamada respondida é gravado, também quando o julgamento falha.
  await recordUsage(deps.db, data, usages);
  if (judgeError) {
    // Recusa, corte ou saída fora do formato: não há veredito, e repetir pode resolver. Falha de rede sobe.
    if (judgeError instanceof AiOutputError) return { status: "unavailable" };
    throw judgeError;
  }

  if (deps.cache) {
    try {
      await deps.cache.set(
        cacheKey,
        JSON.stringify(conflicts),
        deps.cacheTtlSeconds ?? RULE_CONFLICT_CACHE_DEFAULT_TTL_SECONDS,
      );
    } catch (error) {
      deps.onCacheError?.(error);
    }
  }
  return { status: "ok", conflicts: toFindings(conflicts) };
}
