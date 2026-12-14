// Contexto da tarefa guardado por pouco tempo (feature 011, revisão independente). O `/issue-pilot:spec` chama
// `get_issue_context` duas vezes em sequência: o comando (para parar cedo numa pendência bloqueante e ver o
// estado) e o `spec-writer` logo depois, já em `spec_generating`. Sem isto, cada execução relia a tarefa no
// Jira e conferia a saúde da configuração duas vezes. O conteúdo fica só na memória do processo do MCP server.
import type { Issue, IssueContext } from "@issue-pilot/contracts";

/** Por quanto tempo o contexto lido vale (o mesmo da sessão, `SESSION_CACHE_MS`). */
export const CONTEXT_CACHE_MS = 60_000;

interface Entry {
  issueKey: string;
  context: IssueContext;
  loadedAt: number;
}

export class IssueContextCache {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number) {}

  /** A chave leva o token: outro login no mesmo processo não vê o contexto do anterior. */
  private keyOf(token: string, repositoryId: string, issueKey: string): string {
    return `${token}\0${repositoryId}\0${issueKey}`;
  }

  get(token: string, repositoryId: string, issueKey: string): IssueContext | null {
    const key = this.keyOf(token, repositoryId, issueKey);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.now() - entry.loadedAt >= CONTEXT_CACHE_MS) {
      this.entries.delete(key);
      return null;
    }
    return entry.context;
  }

  set(token: string, repositoryId: string, issueKey: string, context: IssueContext): void {
    this.entries.set(this.keyOf(token, repositoryId, issueKey), {
      issueKey,
      context,
      loadedAt: this.now(),
    });
  }

  /**
   * A tarefa mudou de estado por este processo (`transition_issue`): o contexto guardado segue o estado novo.
   * Só o estado: o resto da tarefa no contexto passou pela varredura de segredos, e a resposta da transição não.
   */
  updateState(issue: Pick<Issue, "key" | "state">): void {
    for (const entry of this.entries.values()) {
      if (entry.issueKey === issue.key) {
        entry.context = { ...entry.context, issue: { ...entry.context.issue, state: issue.state } };
      }
    }
  }

  /** A spec da tarefa mudou (`save_spec`): o contexto guardado não serve mais. */
  forget(issueKey: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.issueKey === issueKey) this.entries.delete(key);
    }
  }
}
