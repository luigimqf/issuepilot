// Estado dos PRs do fake do GitHub numa pasta (feature 014; só em testes). No e2e, a API abre o PR, o worker
// lê a revisão e o teste prepara os dois: com `INTEGRATIONS_FAKE_DIR`, os PRs, as revisões e os heads das
// branches de um repositório ficam em arquivos que os três leem e gravam. Cada instalação tem a própria pasta:
// tenants de cenários diferentes usam o mesmo `acme/payments` sem se misturar.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakePullRequest {
  id: string;
  number: number;
  url: string;
  draft: boolean;
  state: "open" | "closed" | "merged";
  head: string;
  base: string;
  title: string;
  body: string;
}

export interface FakeReviewComment {
  id: string;
  author: string;
  body: string;
  path: string | null;
  line: number | null;
  /** ISO 8601. */
  createdAt: string;
}

export interface FakeReview {
  id: string;
  state: "approved" | "changes_requested" | "commented" | "dismissed";
  author: string;
  body: string;
  url: string;
  /** ISO 8601. */
  submittedAt: string;
  comments: FakeReviewComment[];
}

/** Operação que o teste manda o fake recusar (o GitHub "fora do ar" ou recusando a chamada). */
export type FakeGithubFailure = "open_pull_request" | "mark_ready_for_review" | "get_review";

const SAFE_NAME = /^[A-Za-z0-9_.-]+$/;

function safe(name: string): string {
  if (!SAFE_NAME.test(name) || name.startsWith(".")) {
    throw new Error(`Nome inválido para o fake do GitHub: ${name}`);
  }
  return name;
}

export class FakeGithubSharedStore {
  private readonly dir: string;

  /** `repo` é `dono/nome`. */
  constructor(base: string, installationId: string, repo: string) {
    const [owner, name, ...rest] = repo.split("/");
    if (!owner || !name || rest.length > 0) throw new Error(`Repositório inválido: ${repo}`);
    this.dir = join(base, "github", safe(installationId), `${safe(owner)}__${safe(name)}`);
  }

  pullRequests(): FakePullRequest[] {
    return this.read<FakePullRequest[]>("pulls.json") ?? [];
  }

  savePullRequests(pulls: readonly FakePullRequest[]): void {
    this.write("pulls.json", pulls);
  }

  reviews(number: number): FakeReview[] {
    return this.read<FakeReview[]>(`reviews-${number}.json`) ?? [];
  }

  addReview(number: number, review: FakeReview): void {
    this.write(`reviews-${number}.json`, [...this.reviews(number), review]);
  }

  /** Cópia `--bare` local que faz as vezes do repositório no GitHub: o head de uma branch é lido dela. */
  setRemote(path: string): void {
    this.write("remote.json", { path });
  }

  /** Head de uma branch informado à mão (vence o do repositório local). */
  setBranchHead(branch: string, sha: string | null): void {
    const heads = this.read<Record<string, string>>("heads.json") ?? {};
    if (sha === null) delete heads[branch];
    else heads[branch] = sha;
    this.write("heads.json", heads);
  }

  /** Commit atual da branch: o informado à mão ou o do repositório `--bare`; nulo se a branch não existe. */
  branchHead(branch: string): string | null {
    const fixed = this.read<Record<string, string>>("heads.json")?.[branch];
    if (fixed) return fixed;
    const remote = this.read<{ path: string }>("remote.json")?.path;
    if (!remote) return null;
    const loose = readText(join(remote, "refs", "heads", ...branch.split("/")));
    if (loose) return loose.trim();
    // Depois de um `git gc`, as referências ficam num arquivo só.
    const packed = readText(join(remote, "packed-refs"));
    const line = packed?.split(/\r?\n/).find((row) => row.endsWith(` refs/heads/${branch}`));
    return line ? line.split(" ")[0]! : null;
  }

  setFailure(operation: FakeGithubFailure | null): void {
    this.write("failure.json", { operation });
  }

  failure(): FakeGithubFailure | null {
    return this.read<{ operation: FakeGithubFailure | null }>("failure.json")?.operation ?? null;
  }

  private read<T>(name: string): T | null {
    const raw = readText(join(this.dir, name));
    return raw === null ? null : (JSON.parse(raw) as T);
  }

  /** Grava num arquivo temporário e renomeia: quem lê nunca vê o arquivo pela metade. */
  private write(name: string, value: unknown): void {
    mkdirSync(this.dir, { recursive: true });
    const target = join(this.dir, name);
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temporary, JSON.stringify(value), "utf8");
    renameSync(temporary, target);
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
