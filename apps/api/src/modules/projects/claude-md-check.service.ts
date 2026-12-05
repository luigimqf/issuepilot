// Checagem do CLAUDE.md (D11): lê o arquivo na raiz, no commit atual do branch padrão (ou no `after` de um push),
// aplica `checkClaudeMd` e grava. `repository.claude_md_checked` só quando status ou seções faltando mudam.
import { Injectable } from "@nestjs/common";
import type { ClaudeMdCheck } from "@issue-pilot/contracts";
import { appendEvent, repositoriesRepo, type RepositoryRow, type Tx } from "@issue-pilot/db";
import { checkClaudeMd, claudeMdCheckChanged, type ClaudeMdCheckResult } from "@issue-pilot/domain";
import type { GitProvider } from "@issue-pilot/integrations";

export const CLAUDE_MD_PATH = "CLAUDE.md";

export interface ClaudeMdReading extends ClaudeMdCheckResult {
  commitSha: string;
}

/** Quem pediu a checagem: o usuário ou o provedor do webhook (`actor_id` = nome do provedor). */
export type EventActor = { type: "user"; id: string } | { type: "webhook"; id: "github" };

@Injectable()
export class ClaudeMdCheckService {
  /** Relógio injetável nos testes. */
  now: () => Date = () => new Date();

  /** Lê no commit dado ou, sem ele, no commit atual do branch. Erros do GitHub sobem como `IntegrationError`. */
  async read(
    git: GitProvider,
    repo: { fullName: string; defaultBranch: string },
    commitSha?: string,
  ): Promise<ClaudeMdReading> {
    const sha = commitSha ?? (await git.getBranchHead(repo.fullName, repo.defaultBranch));
    const file = await git.getFile(repo.fullName, CLAUDE_MD_PATH, sha);
    return { ...checkClaudeMd(file?.content ?? null), commitSha: sha };
  }

  /** Grava o resultado (e o branch/nome atuais, vindos do push); evento só se status ou seções mudaram. */
  async save(
    tx: Tx,
    current: RepositoryRow,
    reading: ClaudeMdReading,
    actor: EventActor,
    extras: { defaultBranch?: string; fullName?: string } = {},
  ): Promise<RepositoryRow> {
    const saved = await repositoriesRepo.saveClaudeMdCheck(tx, current.id, {
      status: reading.status,
      missingSections: reading.missingSections,
      commitSha: reading.commitSha,
      checkedAt: this.now(),
      ...extras,
    });
    if (!saved) throw new Error("Repositório sumiu durante a checagem do CLAUDE.md.");
    const changed = claudeMdCheckChanged(
      { status: current.claudeMdStatus, missingSections: current.claudeMdMissingSections },
      reading,
    );
    if (changed) {
      await appendEvent(tx, {
        tenantId: current.tenantId,
        eventType: "repository.claude_md_checked",
        actorType: actor.type,
        actorId: actor.id,
        payload: {
          repositoryId: current.id,
          projectId: current.projectId,
          status: reading.status,
          missingSections: reading.missingSections,
          commitSha: reading.commitSha,
        },
      });
    }
    return saved;
  }
}

export const toClaudeMdCheck = (row: RepositoryRow): ClaudeMdCheck => ({
  status: row.claudeMdStatus,
  commitSha: row.claudeMdCommitSha,
  missingSections: row.claudeMdMissingSections,
  checkedAt: row.claudeMdCheckedAt?.toISOString() ?? null,
});
