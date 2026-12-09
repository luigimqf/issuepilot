// Checagem de consistência `CLAUDE.md` × regra (ADR-0007 e ADR-0011; feature 008). Roda no worker, por evento:
// quando o `CLAUDE.md` validado de um repositório muda (`checkRepositoryClaudeMd`) e quando uma regra ativa
// ganha versão ou uma sugerida é aprovada (`checkRuleAgainstClaudeMd`). Não há varredura agendada.
// O veredito vem do juiz (`@issue-pilot/ai`); aqui ficam o que é comparado, o registro de consumo
// (`ai_usage_records`, sempre, numa transação própria antes dos achados) e a gravação dos achados.
//
// Custo: nada a comparar não chama o modelo; o arquivo já comparado com as mesmas regras em outro repositório
// do tenant tem os achados copiados; e a regra que muda é comparada uma vez por conteúdo distinto, não uma
// vez por repositório. Todo par (conteúdo atual, versão atual de regra efetiva) continua sendo comparado.
import {
  AiOutputError,
  CLAUDE_MD_CONSISTENCY_MAX_CHARS,
  CLAUDE_MD_CONSISTENCY_MAX_RULES,
  type AiUsage,
  type ClaudeMdRuleConflict,
  type ClaudeMdRuleJudge,
  type RuleForJudgment,
} from "@issue-pilot/ai";
import {
  aiUsageRepo,
  consistencyFindingsRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type RepositoryRow,
  type RuleView,
  type Tx,
} from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";

/** Regras por chamada ao modelo (o máximo que o juiz aceita). */
export const CLAUDE_MD_CONSISTENCY_BATCH_SIZE = CLAUDE_MD_CONSISTENCY_MAX_RULES;

export interface ClaudeMdConsistencyDeps {
  db: DbClient;
  judge: ClaudeMdRuleJudge;
  /**
   * Lê o `CLAUDE.md` do repositório no commit validado (o worker usa o adapter do Git; o conteúdo não fica
   * no banco). Nulo: o arquivo não existe mais naquele commit.
   */
  readClaudeMd(repository: {
    tenantId: string;
    fullName: string;
    commitSha: string;
  }): Promise<string | null>;
}

export type ClaudeMdRepositoryCheckResult =
  | {
      status: "checked";
      findings: number;
      calls: number;
      /** Os achados vieram de outro repositório com o mesmo conteúdo e as mesmas regras, sem chamada. */
      copied: boolean;
    }
  | {
      status: "skipped";
      /**
       * `not_found`: repositório desvinculado. `no_file`: sem `CLAUDE.md` validado (ou sumiu no commit).
       * `already_checked`: este conteúdo já foi comparado. `too_large`: arquivo acima do limite do juiz (não é
       * cortado). `stale`: o conteúdo validado mudou durante o julgamento (quem chama tenta de novo).
       */
      reason: "not_found" | "no_file" | "already_checked" | "too_large" | "stale";
    };

export type ClaudeMdRuleCheckResult =
  | { status: "checked"; repositories: number; calls: number; findings: number }
  | {
      status: "skipped";
      /**
       * `not_active`: a regra não existe ou não está ativa. `no_repositories`: nenhum repositório do escopo
       * tem `CLAUDE.md` validado. `stale`: a regra mudou durante o julgamento (a versão nova tem o próprio job).
       */
      reason: "not_active" | "no_repositories" | "stale";
    };

const forJudgment = (rule: RuleView): RuleForJudgment => ({
  ruleVersionId: rule.currentVersionId,
  title: rule.title,
  description: rule.description,
  category: rule.category,
  severity: rule.severity,
});

type WithFile = RepositoryRow & { claudeMdContentSha256: string; claudeMdCommitSha: string };

const hasFile = (repository: RepositoryRow): repository is WithFile =>
  repository.claudeMdContentSha256 !== null && repository.claudeMdCommitSha !== null;

/**
 * Julga o conteúdo contra as regras, em lotes, e grava o consumo de toda chamada respondida numa transação
 * própria, também quando o juiz falha num lote ou descarta a resposta. O erro do juiz sobe depois da gravação.
 */
async function judgeAndRecordUsage(
  deps: ClaudeMdConsistencyDeps,
  tenantId: string,
  claudeMd: string,
  rules: RuleForJudgment[],
): Promise<{ conflicts: ClaudeMdRuleConflict[]; calls: number }> {
  const usages: AiUsage[] = [];
  const conflicts: ClaudeMdRuleConflict[] = [];
  let calls = 0;
  let judgeError: unknown = null;
  // Mais de um lote: o bloco do arquivo vai marcado para o cache de prompt (os lotes rodam em sequência).
  const cacheClaudeMd = rules.length > CLAUDE_MD_CONSISTENCY_BATCH_SIZE;
  try {
    for (let i = 0; i < rules.length; i += CLAUDE_MD_CONSISTENCY_BATCH_SIZE) {
      calls += 1;
      const verdict = await deps.judge.judge({
        claudeMd,
        rules: rules.slice(i, i + CLAUDE_MD_CONSISTENCY_BATCH_SIZE),
        cacheClaudeMd,
      });
      usages.push(...verdict.usages);
      conflicts.push(...verdict.conflicts);
    }
  } catch (error) {
    judgeError = error;
    // A resposta descartada também foi cobrada.
    if (error instanceof AiOutputError) usages.push(...error.usages);
  }
  try {
    if (usages.length > 0) {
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
  } catch (recordError) {
    // Os dois erros sobem: o do juiz (motivo do retry) e o da gravação do consumo.
    if (judgeError) {
      throw new AggregateError(
        [judgeError, recordError],
        "Falha na checagem do CLAUDE.md e ao gravar o consumo de IA.",
        { cause: recordError },
      );
    }
    throw recordError;
  }
  if (judgeError) throw judgeError;
  return { conflicts, calls };
}

const sameVersions = (a: readonly RuleView[], b: readonly RuleView[]) => {
  if (a.length !== b.length) return false;
  const ids = new Set(a.map((rule) => rule.currentVersionId));
  return b.every((rule) => ids.has(rule.currentVersionId));
};

/** Troca os achados abertos do repositório pelos informados e marca o conteúdo como comparado. */
async function replaceRepositoryFindings(
  tx: Tx,
  repository: WithFile,
  conflicts: readonly ClaudeMdRuleConflict[],
): Promise<number> {
  await consistencyFindingsRepo.resolveClaudeMdFindings(tx, repository.id);
  let findings = 0;
  for (const conflict of conflicts) {
    const inserted = await consistencyFindingsRepo.insertFinding(tx, {
      id: uuidv7(),
      tenantId: repository.tenantId,
      kind: "claude_md_rule",
      repositoryId: repository.id,
      claudeMdCommitSha: repository.claudeMdCommitSha,
      ruleVersionIds: [conflict.ruleVersionId],
      explanation: conflict.explanation,
    });
    if (inserted) findings += 1;
  }
  await repositoriesRepo.markClaudeMdConsistencyChecked(
    tx,
    repository.id,
    repository.claudeMdContentSha256,
  );
  return findings;
}

/**
 * O `CLAUDE.md` validado do repositório mudou: compara o conteúdo com as regras ativas efetivas (tenant,
 * projeto e repositório) e troca os achados abertos do repositório pelos do conteúdo atual. Idempotente:
 * conteúdo já comparado não chama o modelo.
 */
export async function checkRepositoryClaudeMd(
  deps: ClaudeMdConsistencyDeps,
  input: { tenantId: string; repositoryId: string },
): Promise<ClaudeMdRepositoryCheckResult> {
  const { tenantId, repositoryId } = input;

  type Loaded =
    | { done: ClaudeMdRepositoryCheckResult }
    | { done: null; repository: WithFile; rules: RuleView[] };
  const loaded = await deps.db.withTenant(tenantId, async (tx): Promise<Loaded> => {
    const repository = await repositoriesRepo.findRepository(tx, repositoryId, { lock: "share" });
    if (!repository) return { done: { status: "skipped", reason: "not_found" } };
    if (!hasFile(repository)) return { done: { status: "skipped", reason: "no_file" } };
    if (repository.claudeMdConsistencySha256 === repository.claudeMdContentSha256) {
      return { done: { status: "skipped", reason: "already_checked" } };
    }
    const rules = await rulesRepo.listEffectiveRules(tx, repository);
    // Sem regra ativa efetiva não há o que comparar: o conteúdo conta como comparado, sem ler o arquivo.
    if (rules.length === 0) {
      await replaceRepositoryFindings(tx, repository, []);
      return { done: { status: "checked", findings: 0, calls: 0, copied: false } };
    }
    // Outro repositório do tenant já teve este conteúdo comparado com as mesmas versões de regra: os achados
    // dele valem aqui, sem chamar o modelo.
    const twins = await repositoriesRepo.listComparedWithContent(
      tx,
      repository.claudeMdContentSha256,
      repository.id,
    );
    for (const twin of twins) {
      if (!sameVersions(rules, await rulesRepo.listEffectiveRules(tx, twin))) continue;
      const current = new Set(rules.map((rule) => rule.currentVersionId));
      const copied = (await consistencyFindingsRepo.listOpenClaudeMdFindings(tx, [twin.id]))
        .filter((finding) => current.has(finding.ruleVersionId))
        .map((finding) => ({
          ruleVersionId: finding.ruleVersionId,
          explanation: finding.explanation,
        }));
      const findings = await replaceRepositoryFindings(tx, repository, copied);
      return { done: { status: "checked", findings, calls: 0, copied: true } };
    }
    return { done: null, repository, rules };
  });
  if (loaded.done !== null) return loaded.done;
  const { repository, rules } = loaded;

  // A leitura do GitHub e as chamadas ao modelo ficam fora de transação: nenhuma conexão espera pela rede.
  const claudeMd = await deps.readClaudeMd({
    tenantId,
    fullName: repository.fullName,
    commitSha: repository.claudeMdCommitSha,
  });
  if (claudeMd === null) return { status: "skipped", reason: "no_file" };
  // Nunca corta o arquivo: acima do limite, a checagem não roda.
  if (claudeMd.length > CLAUDE_MD_CONSISTENCY_MAX_CHARS) {
    return { status: "skipped", reason: "too_large" };
  }
  const { conflicts, calls } = await judgeAndRecordUsage(
    deps,
    tenantId,
    claudeMd,
    rules.map(forJudgment),
  );

  const ruleIdByVersion = new Map(rules.map((rule) => [rule.currentVersionId, rule.id]));
  return deps.db.withTenant(tenantId, async (tx): Promise<ClaudeMdRepositoryCheckResult> => {
    // Trava as regras dos achados: edição ou arquivamento concorrente espera este commit e então resolve o
    // achado novo (ou já mudou, e a releitura abaixo descarta o conflito).
    await rulesRepo.lockRulesForShare(
      tx,
      conflicts.flatMap((conflict) => ruleIdByVersion.get(conflict.ruleVersionId) ?? []),
    );
    // O arquivo pode ter mudado enquanto o modelo respondia: o veredito vale só para o conteúdo julgado.
    const current = await repositoriesRepo.findRepository(tx, repositoryId, { lock: "share" });
    if (
      !current ||
      !hasFile(current) ||
      current.claudeMdContentSha256 !== repository.claudeMdContentSha256
    ) {
      return { status: "skipped", reason: "stale" };
    }
    // Regra que mudou ou deixou de valer durante o julgamento: o job dela trata do par.
    const stillEffective = new Set(
      (await rulesRepo.listEffectiveRules(tx, current)).map((rule) => rule.currentVersionId),
    );
    const findings = await replaceRepositoryFindings(
      tx,
      current,
      conflicts.filter((conflict) => stillEffective.has(conflict.ruleVersionId)),
    );
    return { status: "checked", findings, calls, copied: false };
  });
}

/**
 * Uma regra ativa ganhou versão (ou uma sugerida foi aprovada): compara só ela com o `CLAUDE.md` dos
 * repositórios em que vale. Os repositórios são agrupados pelo hash do arquivo: uma chamada por conteúdo
 * distinto, e o veredito vale para todos os repositórios do grupo. Só mexe nos achados dessa regra.
 */
export async function checkRuleAgainstClaudeMd(
  deps: ClaudeMdConsistencyDeps,
  input: { tenantId: string; ruleId: string },
): Promise<ClaudeMdRuleCheckResult> {
  const { tenantId, ruleId } = input;

  const loaded = await deps.db.withTenant(tenantId, async (tx) => {
    const rule = await rulesRepo.findRule(tx, ruleId);
    if (!rule || rule.status !== "active") return null;
    const repositories = (
      await repositoriesRepo.listForRuleScope(tx, rule.scopeType, rule.scopeId)
    ).filter(hasFile);
    return { rule, repositories };
  });
  if (!loaded) return { status: "skipped", reason: "not_active" };
  const { rule, repositories } = loaded;
  if (repositories.length === 0) return { status: "skipped", reason: "no_repositories" };

  const groups = new Map<string, WithFile[]>();
  for (const repository of repositories) {
    const sha = repository.claudeMdContentSha256;
    groups.set(sha, [...(groups.get(sha) ?? []), repository]);
  }

  let calls = 0;
  let findings = 0;
  for (const [contentSha, group] of groups) {
    const sample = group[0]!;
    const claudeMd = await deps.readClaudeMd({
      tenantId,
      fullName: sample.fullName,
      commitSha: sample.claudeMdCommitSha,
    });
    if (claudeMd === null || claudeMd.length > CLAUDE_MD_CONSISTENCY_MAX_CHARS) continue;
    const verdict = await judgeAndRecordUsage(deps, tenantId, claudeMd, [forJudgment(rule)]);
    calls += verdict.calls;
    const conflict = verdict.conflicts.find((c) => c.ruleVersionId === rule.currentVersionId);

    const written = await deps.db.withTenant(tenantId, async (tx): Promise<number | null> => {
      await rulesRepo.lockRulesForShare(tx, [ruleId]);
      // A regra pode ter mudado enquanto o modelo respondia: o veredito vale só para a versão julgada.
      const current = await rulesRepo.findRule(tx, ruleId);
      if (
        !current ||
        current.status !== "active" ||
        current.currentVersionId !== rule.currentVersionId
      ) {
        return null;
      }
      let inserted = 0;
      for (const member of group) {
        const repository = await repositoriesRepo.findRepository(tx, member.id, { lock: "share" });
        // Repositório desvinculado ou com outro conteúdo desde a leitura: o job do arquivo trata dele.
        if (
          !repository ||
          !hasFile(repository) ||
          repository.claudeMdContentSha256 !== contentSha
        ) {
          continue;
        }
        await consistencyFindingsRepo.resolveClaudeMdFindings(tx, repository.id, { ruleId });
        if (!conflict) continue;
        const added = await consistencyFindingsRepo.insertFinding(tx, {
          id: uuidv7(),
          tenantId,
          kind: "claude_md_rule",
          repositoryId: repository.id,
          claudeMdCommitSha: repository.claudeMdCommitSha,
          ruleVersionIds: [rule.currentVersionId],
          explanation: conflict.explanation,
        });
        if (added) inserted += 1;
      }
      return inserted;
    });
    if (written === null) return { status: "skipped", reason: "stale" };
    findings += written;
  }
  return { status: "checked", repositories: repositories.length, calls, findings };
}
