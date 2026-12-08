// Sugestão de regras a partir de um documento indexado (ADR-0007; feature 006). Roda no worker depois da
// indexação, e na varredura das versões que ficaram sem sugestão. As candidatas vêm do sugeridor
// (`@issue-pilot/ai`); aqui ficam as condições para rodar, o registro de consumo (`ai_usage_records`, sempre,
// numa transação própria) e a gravação das regras como `suggested`. A aprovação é da feature 005.
import {
  AiOutputError,
  normalizeRuleTitle,
  type AiUsage,
  type RuleSuggester,
} from "@issue-pilot/ai";
import {
  aiUsageRepo,
  appendEvent,
  knowledgeRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type Tx,
} from "@issue-pilot/db";
import { RULE_SUGGESTIONS_PER_VERSION, ruleEventPayload, suggestsRules } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";

export interface RuleSuggestionDeps {
  db: DbClient;
  suggester: RuleSuggester;
}

export type RuleSuggestionSkipReason =
  /** A versão não existe ou não está `indexed`. */
  | "not_indexed"
  | "archived"
  /** O tipo do documento não gera sugestão de regras. */
  | "not_eligible"
  | "already_suggested"
  /** Uma versão mais nova do documento já foi indexada (a sugestão roda nela). */
  | "superseded"
  /** Documento de escopo `repository` cujo repositório foi desvinculado. */
  | "repository_unlinked";

export type RuleSuggestionOutcome =
  | { status: "suggested"; rules: number }
  /** A resposta do modelo veio e não serve (recusa, corte, formato): o consumo é gravado e a versão, encerrada. */
  | { status: "discarded"; reason: "refusal" | "truncated" | "invalid_output" }
  | { status: "skipped"; reason: RuleSuggestionSkipReason };

async function recordUsage(db: DbClient, tenantId: string, usages: readonly AiUsage[]) {
  if (usages.length === 0) return;
  await db.withTenant(tenantId, async (tx) => {
    for (const usage of usages) {
      await aiUsageRepo.insertAiUsage(tx, {
        id: uuidv7(),
        tenantId,
        operation: "rule_suggestion",
        ...usage,
      });
    }
  });
}

/** A versão pode receber sugestões agora? Devolve o motivo para pular, ou nulo. */
async function skipReason(
  tx: Tx,
  found: Awaited<ReturnType<typeof knowledgeRepo.findVersion>>,
): Promise<RuleSuggestionSkipReason | null> {
  if (!found || found.version.ingestionStatus !== "indexed") return "not_indexed";
  const { document, version } = found;
  if (document.archivedAt !== null) return "archived";
  if (!suggestsRules(document.docType)) return "not_eligible";
  if (version.rulesSuggestedAt !== null) return "already_suggested";
  if (document.indexedVersion !== version.version) return "superseded";
  if (document.scopeType === "repository") {
    // Trava em `share`: o desvínculo (que arquiva o documento e apaga o repositório) espera este commit.
    const repository = await repositoriesRepo.findRepository(tx, document.scopeId!, {
      lock: "share",
    });
    if (!repository) return "repository_unlinked";
  }
  return null;
}

/**
 * Pede regras candidatas à IA para a versão indexada e as grava como `suggested`, com a versão do documento
 * como origem e o escopo do documento. Idempotente: `rules_suggested_at` marca a versão como encerrada, e
 * títulos que já vieram do mesmo documento (em qualquer status) não se repetem.
 *
 * O consumo de toda chamada que respondeu é gravado numa transação própria. Resposta descartada encerra a
 * versão sem regras (o documento continua "Indexado"). Falha sem resposta (rede, API fora, sem chave) sobe,
 * para o job tentar de novo; a varredura cobre o que sobrar.
 */
export async function suggestRulesFromDocument(
  deps: RuleSuggestionDeps,
  input: { tenantId: string; versionId: string },
): Promise<RuleSuggestionOutcome> {
  const { tenantId, versionId } = input;

  type Loaded = { skip: RuleSuggestionSkipReason } | { skip: null; docType: string; text: string };
  const loaded = await deps.db.withTenant(tenantId, async (tx): Promise<Loaded> => {
    const found = await knowledgeRepo.findVersion(tx, versionId);
    const skip = await skipReason(tx, found);
    if (skip) return { skip };
    const chunks = await knowledgeRepo.listVersionChunks(tx, versionId);
    return {
      skip: null,
      docType: found!.document.docType,
      text: chunks.map((chunk) => chunk.content).join("\n\n"),
    };
  });
  if (loaded.skip !== null) return { status: "skipped", reason: loaded.skip };

  // A chamada ao modelo fica fora de transação: nenhuma conexão do banco espera pela rede.
  let suggestions;
  try {
    const result = await deps.suggester.suggest({ docType: loaded.docType, text: loaded.text });
    await recordUsage(deps.db, tenantId, result.usages);
    suggestions = result.suggestions;
  } catch (error) {
    if (error instanceof AiOutputError && error.billed) {
      await recordUsage(deps.db, tenantId, error.usages);
      await deps.db.withTenant(tenantId, (tx) => knowledgeRepo.markRulesSuggested(tx, versionId));
      return {
        status: "discarded",
        reason: error.reason as "refusal" | "truncated" | "invalid_output",
      };
    }
    throw error;
  }

  return deps.db.withTenant(tenantId, async (tx): Promise<RuleSuggestionOutcome> => {
    // Trava a versão: duas entregas do job não gravam as mesmas regras.
    await knowledgeRepo.lockVersion(tx, versionId);
    // O documento pode ter mudado enquanto o modelo respondia (arquivado, versão nova, desvínculo).
    const found = await knowledgeRepo.findVersion(tx, versionId);
    const skip = await skipReason(tx, found);
    if (skip) return { status: "skipped", reason: skip };
    const { document } = found!;

    const taken = new Set(
      (await rulesRepo.listRuleTitlesFromDocument(tx, document.id)).map(normalizeRuleTitle),
    );
    let rules = 0;
    for (const suggestion of suggestions) {
      if (rules === RULE_SUGGESTIONS_PER_VERSION) break;
      const key = normalizeRuleTitle(suggestion.title);
      if (taken.has(key)) continue;
      taken.add(key);
      const rule = await rulesRepo.insertSuggestedRule(tx, {
        id: uuidv7(),
        versionId: uuidv7(),
        tenantId,
        scopeType: document.scopeType,
        scopeId: document.scopeId,
        title: suggestion.title,
        description: suggestion.description,
        category: suggestion.category,
        severity: suggestion.severity,
        sourceDocumentVersionId: versionId,
      });
      await appendEvent(tx, {
        tenantId,
        eventType: "rule.version_created",
        actorType: "system",
        actorId: null,
        projectId: rule.projectId,
        ruleVersionIds: [rule.currentVersionId],
        payload: ruleEventPayload(rule, {
          source: "document",
          documentId: document.id,
          documentVersionId: versionId,
        }),
      });
      rules += 1;
    }
    await knowledgeRepo.markRulesSuggested(tx, versionId);
    return { status: "suggested", rules };
  });
}
