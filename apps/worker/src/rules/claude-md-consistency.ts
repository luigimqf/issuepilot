// Fila `rules`, job `claude_md.consistency.check` (feature 008; ADR-0007 e ADR-0011): compara o `CLAUDE.md`
// validado dos repositórios com as regras do tenant e grava `consistency_findings`. Duas formas:
// - `{ tenantId, repositoryId }`: o arquivo mudou (a API enfileira depois do vínculo, da revalidação ou do push);
// - `{ tenantId, ruleId, version }`: a regra ganhou versão ou foi aprovada (este worker enfileira depois da
//   checagem regra × regra).
// O conteúdo é lido do GitHub no commit validado, pela instalação do tenant: não fica no banco nem na fila,
// e nunca vai para o log.
import type { ClaudeMdRuleJudge } from "@issue-pilot/ai";
import { integrationsRepo, type DbClient } from "@issue-pilot/db";
import { isClaudeMdRepositoryJob, type ClaudeMdConsistencyJobData } from "@issue-pilot/domain";
import type { IntegrationProviders } from "@issue-pilot/integrations";
import {
  checkRepositoryClaudeMd,
  checkRuleAgainstClaudeMd,
  type ClaudeMdRepositoryCheckResult,
  type ClaudeMdRuleCheckResult,
} from "@issue-pilot/rules";
import { log } from "../logger.js";
import { errorName } from "./consistency.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLAUDE_MD_PATH = "CLAUDE.md";

/** O conteúdo validado mudou enquanto o modelo respondia: o BullMQ repete o job, que lê o conteúdo novo. */
export class ClaudeMdChangedError extends Error {
  constructor() {
    super("O CLAUDE.md mudou durante a checagem; o job será repetido.");
    this.name = "ClaudeMdChangedError";
  }
}

/** Dados do job vêm do Redis: conferidos antes de usar. */
function parseJob(data: unknown): ClaudeMdConsistencyJobData {
  const job = (data ?? {}) as Record<string, unknown>;
  const uuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
  if (uuid(job.tenantId) && uuid(job.repositoryId)) {
    return { tenantId: job.tenantId, repositoryId: job.repositoryId };
  }
  if (uuid(job.tenantId) && uuid(job.ruleId) && Number.isInteger(job.version)) {
    return { tenantId: job.tenantId, ruleId: job.ruleId, version: job.version as number };
  }
  throw new Error("Job da checagem do CLAUDE.md com dados inválidos.");
}

export interface ClaudeMdConsistencyCheckDeps {
  db: DbClient;
  providers: IntegrationProviders;
  claudeMdConsistency: ClaudeMdRuleJudge;
}

/**
 * Lê o `CLAUDE.md` no commit validado, pela instalação do GitHub do tenant. Sem GitHub conectado, nulo (não
 * há como comparar). Erro do GitHub sobe: o BullMQ tenta de novo.
 */
function claudeMdReader(deps: ClaudeMdConsistencyCheckDeps) {
  return async (repository: { tenantId: string; fullName: string; commitSha: string }) => {
    const integration = await deps.db.withTenant(repository.tenantId, (tx) =>
      integrationsRepo.findIntegrationByProvider(tx, "github"),
    );
    if (!integration || integration.status === "disconnected") return null;
    const git = deps.providers.git.create({ installationId: integration.externalAccountId });
    const file = await git.getFile(repository.fullName, CLAUDE_MD_PATH, repository.commitSha);
    return file?.content ?? null;
  };
}

export async function processClaudeMdConsistencyCheck(
  deps: ClaudeMdConsistencyCheckDeps,
  data: unknown,
): Promise<ClaudeMdRepositoryCheckResult | ClaudeMdRuleCheckResult> {
  const job = parseJob(data);
  const checkDeps = {
    db: deps.db,
    judge: deps.claudeMdConsistency,
    readClaudeMd: claudeMdReader(deps),
  };
  // Ids, nunca o nome do repositório nem o texto das regras.
  const target = isClaudeMdRepositoryJob(job)
    ? { tenantId: job.tenantId, repositoryId: job.repositoryId }
    : { tenantId: job.tenantId, ruleId: job.ruleId };
  try {
    const result = isClaudeMdRepositoryJob(job)
      ? await checkRepositoryClaudeMd(checkDeps, job)
      : await checkRuleAgainstClaudeMd(checkDeps, job);
    log("info", "CLAUDE.md conferido com as regras", { ...target, ...result });
    // No job do arquivo, o conteúdo novo ainda precisa ser comparado: o job falha para o BullMQ repeti-lo
    // (enquanto este roda, o enfileiramento do push novo é ignorado por ter o mesmo id).
    if (isClaudeMdRepositoryJob(job) && result.status === "skipped" && result.reason === "stale") {
      throw new ClaudeMdChangedError();
    }
    return result;
  } catch (error) {
    if (!(error instanceof ClaudeMdChangedError)) {
      // Nunca a mensagem: erros do banco, do GitHub e do modelo podem trazer conteúdo do tenant.
      log("error", "falha na checagem do CLAUDE.md com as regras", {
        ...target,
        error: errorName(error),
      });
    }
    throw error;
  }
}
