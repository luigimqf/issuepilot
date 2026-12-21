// Checagem do CLAUDE.md (D11): lê o arquivo na raiz, no commit atual do branch padrão (ou no `after` de um push),
// aplica `checkClaudeMd` e grava. `repository.claude_md_checked` só quando status ou seções faltando mudam.
// Feature 008 (ADR-0011): grava também o SHA-256 do conteúdo (nunca o conteúdo), resolve os achados de
// `CLAUDE.md` × regra quando o arquivo some e confere o conteúdo local enviado pelo plugin, sem gravar.
import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { ClaudeMdCheck } from "@issue-pilot/contracts";
import {
  appendEvent,
  consistencyFindingsRepo,
  repositoriesRepo,
  type RepositoryRow,
  type Tx,
} from "@issue-pilot/db";
import { checkClaudeMd, claudeMdCheckChanged, type ClaudeMdCheckResult } from "@issue-pilot/domain";
import type { GitProvider } from "@issue-pilot/integrations";

export const CLAUDE_MD_PATH = "CLAUDE.md";

export interface ClaudeMdReading extends ClaudeMdCheckResult {
  commitSha: string;
  /** SHA-256 do conteúdo lido; nulo quando o arquivo não existe. */
  contentSha256: string | null;
}

/**
 * SHA-256 do conteúdo, com os fins de linha normalizados: o arquivo local do dev no Windows (CRLF) é igual ao
 * do repositório (LF).
 */
export function claudeMdContentSha256(content: string): string {
  return createHash("sha256").update(content.replace(/\r\n/g, "\n"), "utf8").digest("hex");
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
    return {
      ...checkClaudeMd(file?.content ?? null),
      commitSha: sha,
      contentSha256: file ? claudeMdContentSha256(file.content) : null,
    };
  }

  /**
   * Modo `content` (plugin): confere as seções do conteúdo local e o compara com o validado no branch padrão.
   * Não grava nada, não gera evento e não entra em nenhuma decisão do servidor.
   */
  checkContent(
    repository: RepositoryRow,
    content: string,
  ): ClaudeMdCheckResult & { matchesValidated: boolean | null } {
    return {
      ...checkClaudeMd(content),
      matchesValidated:
        repository.claudeMdContentSha256 === null
          ? null
          : claudeMdContentSha256(content) === repository.claudeMdContentSha256,
    };
  }

  /**
   * O conteúdo validado ainda não foi comparado com as regras: pedir a checagem `CLAUDE.md` × regra. Vale para
   * conteúdo novo e para o que ficou sem comparar (fila fora do ar na vez anterior).
   */
  needsConsistencyCheck(saved: RepositoryRow): boolean {
    return (
      saved.claudeMdContentSha256 !== null &&
      saved.claudeMdContentSha256 !== saved.claudeMdConsistencySha256
    );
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
      contentSha256: reading.contentSha256,
      checkedAt: this.now(),
      ...extras,
    });
    if (!saved) throw new Error("Repositório sumiu durante a checagem do CLAUDE.md.");
    // Sem arquivo não há o que conflitar: os achados abertos do repositório são resolvidos aqui, sem IA.
    if (reading.contentSha256 === null) {
      await consistencyFindingsRepo.resolveClaudeMdFindings(tx, current.id);
    }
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
        projectId: current.projectId,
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

/** `conflictingRuleVersionIds`: versões de regra com achado aberto de `CLAUDE.md` × regra no repositório. */
export const toClaudeMdCheck = (
  row: RepositoryRow,
  conflictingRuleVersionIds: string[],
): ClaudeMdCheck => ({
  status: row.claudeMdStatus,
  commitSha: row.claudeMdCommitSha,
  missingSections: row.claudeMdMissingSections,
  conflictingRuleVersionIds,
  checkedAt: row.claudeMdCheckedAt?.toISOString() ?? null,
});
