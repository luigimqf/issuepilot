// Validação de um feedback do dev (feature 012; ADR-0007 e ADR-0014). Roda no worker, a pedido da API, que
// espera o resultado: `POST /issues/{issueKey}/feedback` e `POST /rule-conflict-checks` com `subject: feedback`.
// O feedback é comparado com três coisas: as regras ativas que valem para o repositório (menos as `info`), os
// trechos mais próximos da base de conhecimento e os critérios de aceite da versão atual da spec. O veredito
// vem do juiz (`@issue-pilot/ai`); aqui ficam o que é comparado, o registro de consumo (`ai_usage_records`,
// sempre, numa transação própria) e o cache do veredito.
//
// A busca na base é injetada pelo worker (`@issue-pilot/knowledge`): este pacote não a importa.
import { createHash } from "node:crypto";
import {
  AiOutputError,
  SPEC_CONFLICT_MAX_RULES,
  type AiUsage,
  type ChunkForJudgment,
  type DocumentConflict,
  type FeedbackConflictJudge,
  type RuleForJudgment,
  type ScopeChangeVerdict,
  type SpecConflict,
} from "@issue-pilot/ai";
import { EmbeddingsUnavailableError } from "@issue-pilot/ai/embeddings";
import {
  aiUsageRepo,
  issuesRepo,
  repositoriesRepo,
  rulesRepo,
  specsRepo,
  type DbClient,
  type KnowledgeChunkHit,
  type RuleView,
} from "@issue-pilot/db";
import {
  FEEDBACK_CONFLICT_LIMITS,
  redactSecrets,
  RULE_CONFLICT_CACHE_DEFAULT_TTL_SECONDS,
  searchScopesFor,
  type DocumentConflictFinding,
  type RuleConflictFinding,
  type RuleConflictJobData,
  type RuleConflictJobResult,
  type ScopeChangeJobFinding,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import type { RuleConflictCache } from "./spec-conflict.js";

/** O que a busca na base recebe (o worker a liga a `searchKnowledge`). */
export interface FeedbackChunkSearch {
  tenantId: string;
  /** Tarefa do feedback, para o consumo do embedding. */
  issueId: string;
  /** O feedback, já sem segredos. */
  query: string;
  scopes: ReturnType<typeof searchScopesFor>;
  limit: number;
}

export interface FeedbackConflictDeps {
  db: DbClient;
  feedbackJudge: FeedbackConflictJudge;
  /** Trechos mais próximos do feedback. Sem ela, o feedback é julgado só contra regras e critérios. */
  searchChunks?: (input: FeedbackChunkSearch) => Promise<KnowledgeChunkHit[]>;
  cache?: RuleConflictCache;
  cacheTtlSeconds?: number;
  onCacheError?: (error: unknown) => void;
}

interface CachedVerdict {
  conflicts: SpecConflict[];
  documentConflicts: DocumentConflict[];
  scopeChange: ScopeChangeVerdict;
}

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

const forJudgment = (rule: RuleView): RuleForJudgment => ({
  ruleVersionId: rule.currentVersionId,
  title: rule.title,
  description: rule.description,
  category: rule.category,
  severity: rule.severity,
});

/**
 * Chave do veredito: tenant, o feedback já redigido, as versões das regras, a versão da spec (os critérios) e
 * os trechos comparados. Tudo entra como hash ou id: a chave não carrega conteúdo do tenant.
 */
export function feedbackConflictCacheKey(input: {
  tenantId: string;
  redactedText: string;
  ruleVersionIds: readonly string[];
  specVersionId: string | null;
  chunks: ReadonlyArray<{ documentVersionId: string; content: string }>;
}): string {
  const rules = sha256([...input.ruleVersionIds].sort().join(","));
  const context = sha256(
    [
      input.specVersionId ?? "-",
      ...input.chunks.map((chunk) => `${chunk.documentVersionId}:${sha256(chunk.content)}`),
    ].join(","),
  );
  return `conflict:verdict:${input.tenantId}:feedback:${sha256(input.redactedText)}:${rules}:${context}`;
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

const NO_SCOPE: ScopeChangeJobFinding = {
  detected: false,
  affectedAcceptanceCriteria: [],
  explanation: null,
};

export async function checkFeedbackConflict(
  deps: FeedbackConflictDeps,
  data: RuleConflictJobData,
): Promise<RuleConflictJobResult> {
  const context = await deps.db.withTenant(data.tenantId, async (tx) => {
    const issue = await issuesRepo.findById(tx, data.issueId);
    const repository = await repositoriesRepo.findRepository(tx, data.repositoryId);
    // A API já conferiu; se algo sumiu ou não bate entre a requisição e o job, não há veredito a dar.
    if (!issue || !repository || repository.projectId !== issue.projectId) return null;
    const rules = await rulesRepo.listEffectiveRules(tx, repository);
    const spec = await specsRepo.findSpecByIssue(tx, issue.id);
    return {
      repository,
      // Regra `info` é orientação: não entra no veredito nem é enviada ao modelo.
      rules: rules.filter((rule) => rule.severity !== "info"),
      specVersionId: spec?.current.id ?? null,
      criteria: spec?.current.acceptanceCriteria ?? [],
    };
  });
  if (!context) return { status: "unavailable" };
  const { rules, criteria, specVersionId } = context;

  // Mesma varredura que o prompt faz: a busca, o juiz e a chave do cache veem o feedback sem segredos.
  const text = redactSecrets(data.text.replace(/\r\n/g, "\n")).text;

  let hits: KnowledgeChunkHit[] = [];
  if (deps.searchChunks) {
    try {
      hits = await deps.searchChunks({
        tenantId: data.tenantId,
        issueId: data.issueId,
        query: text,
        scopes: searchScopesFor(context.repository),
        limit: FEEDBACK_CONFLICT_LIMITS.chunks,
      });
    } catch (error) {
      // Fornecedor de embeddings fora: sem os trechos não há veredito completo, e o dev repete o envio.
      if (error instanceof EmbeddingsUnavailableError) return { status: "unavailable" };
      throw error;
    }
  }
  const chunks: ChunkForJudgment[] = hits.slice(0, FEEDBACK_CONFLICT_LIMITS.chunks).map((hit) => ({
    documentVersionId: hit.documentVersionId,
    documentTitle: hit.title,
    documentVersion: hit.version,
    content: hit.content.slice(0, FEEDBACK_CONFLICT_LIMITS.chunkContent),
  }));

  if (rules.length === 0 && chunks.length === 0 && criteria.length === 0) {
    return { status: "ok", conflicts: [], documentConflicts: [], scopeChange: NO_SCOPE };
  }

  const byVersion = new Map(rules.map((rule) => [rule.currentVersionId, rule]));
  const documents = new Map(hits.map((hit) => [hit.documentVersionId, hit]));
  const toResult = (verdict: CachedVerdict): RuleConflictJobResult => {
    const conflicts: RuleConflictFinding[] = verdict.conflicts.flatMap((conflict) => {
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
    // Vários trechos do mesmo documento contam uma vez (a primeira explicação).
    const seen = new Set<string>();
    const documentConflicts: DocumentConflictFinding[] = verdict.documentConflicts.flatMap(
      (conflict) => {
        const hit = documents.get(conflict.documentVersionId);
        if (!hit || seen.has(conflict.documentVersionId)) return [];
        seen.add(conflict.documentVersionId);
        return [
          {
            documentId: hit.documentId,
            documentVersionId: hit.documentVersionId,
            title: hit.title,
            version: hit.version,
            explanation: conflict.explanation,
          },
        ];
      },
    );
    return { status: "ok", conflicts, documentConflicts, scopeChange: verdict.scopeChange };
  };

  const cacheKey = feedbackConflictCacheKey({
    tenantId: data.tenantId,
    redactedText: text,
    ruleVersionIds: [...byVersion.keys()],
    specVersionId,
    chunks,
  });
  if (deps.cache) {
    try {
      const cached = await deps.cache.get(cacheKey);
      if (cached !== null) return toResult(JSON.parse(cached) as CachedVerdict);
    } catch (error) {
      deps.onCacheError?.(error);
    }
  }

  const usages: AiUsage[] = [];
  const verdict: CachedVerdict = { conflicts: [], documentConflicts: [], scopeChange: NO_SCOPE };
  let judgeError: unknown = null;
  const candidates = rules.map(forJudgment);
  // Mais de um lote de regras: o bloco do feedback vai marcado para o cache de prompt.
  const cacheText = candidates.length > SPEC_CONFLICT_MAX_RULES;
  try {
    // Ao menos uma chamada, mesmo sem regra: os trechos e os critérios vão só na primeira.
    for (let i = 0; i === 0 || i < candidates.length; i += SPEC_CONFLICT_MAX_RULES) {
      const first = i === 0;
      const answer = await deps.feedbackJudge.judge({
        text,
        rules: candidates.slice(i, i + SPEC_CONFLICT_MAX_RULES),
        chunks: first ? chunks : [],
        acceptanceCriteria: first ? criteria : [],
        cacheText,
      });
      usages.push(...answer.usages);
      verdict.conflicts.push(...answer.conflicts);
      if (first) {
        verdict.documentConflicts = answer.documentConflicts;
        verdict.scopeChange = answer.scopeChange;
      }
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
        JSON.stringify(verdict),
        deps.cacheTtlSeconds ?? RULE_CONFLICT_CACHE_DEFAULT_TTL_SECONDS,
      );
    } catch (error) {
      deps.onCacheError?.(error);
    }
  }
  return toResult(verdict);
}
