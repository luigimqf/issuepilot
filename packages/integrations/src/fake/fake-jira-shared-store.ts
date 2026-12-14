// Estado do fake do Jira numa pasta (feature 010; só em testes). No e2e, a API, o worker e o próprio teste
// são processos diferentes: com `INTEGRATIONS_FAKE_DIR`, as tarefas e os comentários do fake ficam em
// arquivos que os três leem e gravam. Cada conexão tem um "espaço" (vem do código da conexão,
// `fake-ok.<espaço>`, e viaja no token): tenants de cenários diferentes usam a mesma chave (`PAG-42`) no
// mesmo site sem se misturar.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TrackerIssue } from "../issue-tracker/issue-tracker-provider.js";

export const FAKE_JIRA_DEFAULT_SPACE = "default";

export interface FakeJiraComment {
  id: string;
  body: string;
  /** Nome de quem comentou (feature 011); ausente em comentário gravado antes dela. */
  author?: string;
  /** ISO 8601. */
  createdAt?: string;
}

const SAFE_NAME = /^[A-Za-z0-9_-]+$/;

function safe(name: string): string {
  if (!SAFE_NAME.test(name)) throw new Error(`Nome inválido para o fake do Jira: ${name}`);
  return name;
}

export class FakeJiraSharedStore {
  private readonly issuesDir: string;
  private readonly commentsDir: string;

  constructor(dir: string, siteId: string, space: string = FAKE_JIRA_DEFAULT_SPACE) {
    const base = join(dir, safe(siteId), safe(space));
    this.issuesDir = join(base, "issues");
    this.commentsDir = join(base, "comments");
  }

  readIssue(key: string): TrackerIssue | null {
    const raw = read(join(this.issuesDir, `${safe(key)}.json`));
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Omit<TrackerIssue, "updatedAt"> & { updatedAt: string };
    return { ...parsed, updatedAt: new Date(parsed.updatedAt) };
  }

  writeIssue(issue: TrackerIssue): void {
    write(this.issuesDir, `${safe(issue.key)}.json`, JSON.stringify(issue));
  }

  listIssues(): TrackerIssue[] {
    let names: string[];
    try {
      names = readdirSync(this.issuesDir);
    } catch {
      return [];
    }
    return names
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map((name) => this.readIssue(name.slice(0, -".json".length)))
      .filter((issue): issue is TrackerIssue => issue !== null);
  }

  comments(key: string): FakeJiraComment[] {
    const raw = read(join(this.commentsDir, `${safe(key)}.json`));
    return raw === null ? [] : (JSON.parse(raw) as FakeJiraComment[]);
  }

  addComment(key: string, comment: FakeJiraComment): void {
    write(this.commentsDir, `${safe(key)}.json`, JSON.stringify([...this.comments(key), comment]));
  }
}

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** Grava num arquivo temporário e renomeia: quem lê nunca vê o arquivo pela metade. */
function write(dir: string, name: string, content: string): void {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, name);
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, content, "utf8");
  renameSync(temporary, target);
}
