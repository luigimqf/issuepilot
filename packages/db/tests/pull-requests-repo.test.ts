// Repositório de PRs e o que a 014 muda em tarefas e feedbacks, contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDbClient,
  feedbacksRepo,
  identityRepo,
  issuesRepo,
  projectsRepo,
  pullRequestsRepo,
  repositoriesRepo,
  type DbClient,
  type IssueRow,
} from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;
const tenantId = randomUUID();
const otherTenantId = randomUUID();
const userId = randomUUID();
const projectId = randomUUID();
const repositoryId = randomUUID();
const repositoryExternalId = String(Math.floor(Math.random() * 1e9));

beforeAll(async () => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
  for (const id of [tenantId, otherTenantId]) {
    const slug = `t-${id.slice(0, 8)}`;
    await client.withPlatform((tx) =>
      tx.execute(rawSql`
        insert into tenants (id, name, slug, workos_organization_id)
        values (${id}, ${`Tenant ${slug}`}, ${slug}, ${`org_${id}`})`),
    );
  }
  await client.withTenant(tenantId, async (tx) => {
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `ana-${tenantId.slice(0, 8)}@exemplo.com`,
      name: "Ana",
    });
    await projectsRepo.insertProject(tx, { id: projectId, tenantId, name: "Pagamentos" });
    await repositoriesRepo.insertRepository(tx, {
      id: repositoryId,
      tenantId,
      projectId,
      provider: "github",
      externalId: repositoryExternalId,
      fullName: "acme/payments",
      defaultBranch: "main",
    });
  });
});

afterAll(async () => {
  await client.close();
});

let n = 0;
async function seedIssue(state: IssueRow["state"]): Promise<IssueRow> {
  n += 1;
  return client.withTenant(tenantId, (tx) =>
    issuesRepo.insertIssue(tx, {
      id: randomUUID(),
      tenantId,
      projectId,
      externalProvider: "jira",
      externalId: randomUUID(),
      externalKey: `PAG-${n}`,
      externalUrl: `https://acme.atlassian.net/browse/PAG-${n}`,
      title: `Tarefa ${n}`,
      issueType: "feature",
      state,
    }),
  );
}

const values = (issueId: string, number: number) => ({
  id: randomUUID(),
  tenantId,
  issueId,
  repositoryId,
  externalId: `gh-${number}`,
  number,
  url: `https://github.com/acme/payments/pull/${number}`,
  headBranch: "feat/PAG-1-pix",
  baseBranch: "main",
});

describe("pullRequestsRepo", () => {
  it("grava o PR da tarefa como draft e o acha pela tarefa e pelo repositório do fornecedor", async () => {
    const issue = await seedIssue("impl_review");
    const saved = await client.withTenant(tenantId, (tx) =>
      pullRequestsRepo.saveForIssue(tx, values(issue.id, 101)),
    );
    expect(saved).toMatchObject({ state: "draft", number: 101, pendingReviewLogin: null });
    await client.withTenant(tenantId, async (tx) => {
      expect((await pullRequestsRepo.findByIssue(tx, issue.id))?.id).toBe(saved.id);
      const found = await pullRequestsRepo.findByExternalRepository(
        tx,
        "github",
        repositoryExternalId,
        101,
      );
      expect(found?.id).toBe(saved.id);
      expect(
        await pullRequestsRepo.findByExternalRepository(tx, "github", repositoryExternalId, 999),
      ).toBeNull();
      expect(await pullRequestsRepo.findByExternalRepository(tx, "github", "0", 101)).toBeNull();
    });
    // Outro tenant não o enxerga.
    await client.withTenant(otherTenantId, async (tx) => {
      expect(await pullRequestsRepo.findByIssue(tx, issue.id)).toBeNull();
    });
  });

  it("salvar de novo substitui os dados na mesma linha, volta a draft e limpa a revisão pendente", async () => {
    const issue = await seedIssue("impl_review");
    const first = await client.withTenant(tenantId, (tx) =>
      pullRequestsRepo.saveForIssue(tx, values(issue.id, 102)),
    );
    await client.withTenant(tenantId, (tx) =>
      pullRequestsRepo.setState(tx, first.id, "closed", {
        pendingReview: { login: "rita", url: "https://github.com/acme/payments/pull/102#r1" },
      }),
    );
    const second = await client.withTenant(tenantId, (tx) =>
      pullRequestsRepo.saveForIssue(tx, values(issue.id, 103)),
    );
    expect(second).toMatchObject({
      id: first.id,
      number: 103,
      externalId: "gh-103",
      state: "draft",
      pendingReviewLogin: null,
      pendingReviewUrl: null,
    });
    expect(second.updatedAt.getTime()).toBeGreaterThanOrEqual(first.updatedAt.getTime());
  });

  it("setState muda o estado; a revisão pendente só muda quando informada", async () => {
    const issue = await seedIssue("in_code_review");
    const saved = await client.withTenant(tenantId, (tx) =>
      pullRequestsRepo.saveForIssue(tx, values(issue.id, 104)),
    );
    const review = { login: "rita", url: "https://github.com/acme/payments/pull/104#r2" };
    await client.withTenant(tenantId, async (tx) => {
      const pending = await pullRequestsRepo.setState(tx, saved.id, "changes_requested", {
        pendingReview: review,
      });
      expect(pending).toMatchObject({
        state: "changes_requested",
        pendingReviewLogin: "rita",
        pendingReviewUrl: review.url,
      });
      const merged = await pullRequestsRepo.setState(tx, saved.id, "merged");
      expect(merged).toMatchObject({ state: "merged", pendingReviewLogin: "rita" });
      const cleared = await pullRequestsRepo.setState(tx, saved.id, "merged", {
        pendingReview: null,
      });
      expect(cleared?.pendingReviewLogin).toBeNull();
    });
  });

  it("a leitura com trava segura a linha até o fim da transação", async () => {
    const issue = await seedIssue("in_code_review");
    await client.withTenant(tenantId, (tx) =>
      pullRequestsRepo.saveForIssue(tx, values(issue.id, 105)),
    );
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = client.withTenant(tenantId, async (tx) => {
      await pullRequestsRepo.findByIssue(tx, issue.id, { lock: "update" });
      order.push("primeira leu");
      await held;
      order.push("primeira terminou");
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = client.withTenant(tenantId, async (tx) => {
      await pullRequestsRepo.findByIssue(tx, issue.id, { lock: "update" });
      order.push("segunda leu");
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["primeira leu", "primeira terminou", "segunda leu"]);
  });
});

describe("issuesRepo.approveImplementation", () => {
  it("grava o ciclo de gates atual, só com a tarefa em impl_review", async () => {
    const issue = await seedIssue("impl_review");
    const approved = await client.withTenant(tenantId, (tx) =>
      issuesRepo.approveImplementation(tx, issue),
    );
    expect(approved).toMatchObject({
      implApprovedGateCycle: issue.gateCycle,
      state: "impl_review",
    });
    const other = await seedIssue("implementing");
    expect(
      await client.withTenant(tenantId, (tx) => issuesRepo.approveImplementation(tx, other)),
    ).toBeNull();
  });

  it("um ciclo novo invalida a aprovação sem apagar nada", async () => {
    const issue = await seedIssue("impl_review");
    const moved = await client.withTenant(tenantId, async (tx) => {
      const approved = (await issuesRepo.approveImplementation(tx, issue))!;
      return issuesRepo.applyTransition(tx, {
        issue: approved,
        to: "implementing",
        effects: { resetGateIteration: true },
        actor: { actorType: "user", actorId: userId },
        payload: { trigger: "feedback" },
      });
    });
    expect(moved!.gateCycle).toBe(issue.gateCycle + 1);
    expect(moved!.implApprovedGateCycle).toBe(issue.gateCycle);
  });
});

describe("feedbacksRepo — feedback do revisor", () => {
  it("grava a revisão e a acha pelo id externo", async () => {
    const issue = await seedIssue("in_code_review");
    const reviewId = String(Date.now());
    const url = `https://github.com/acme/payments/pull/1#pullrequestreview-${reviewId}`;
    await client.withTenant(tenantId, async (tx) => {
      const row = await feedbacksRepo.insertFeedback(tx, {
        id: randomUUID(),
        tenantId,
        issueId: issue.id,
        repositoryId,
        checkpoint: "pull_request",
        source: "reviewer",
        authorUserId: null,
        reviewerLogin: "rita",
        body: "Trocar o cron por fila.",
        outcome: "accepted",
        externalReviewId: reviewId,
        externalReviewUrl: url,
      });
      expect(row).toMatchObject({ externalReviewId: reviewId, externalReviewUrl: url });
      expect((await feedbacksRepo.findByReview(tx, issue.id, reviewId))?.id).toBe(row.id);
      expect(await feedbacksRepo.findByReview(tx, issue.id, "outra")).toBeNull();
      // Aceito e sem versão: entra na lista dos que podem estar pendentes de aplicação.
      expect((await feedbacksRepo.listUnappliedByIssue(tx, issue.id)).map((f) => f.id)).toEqual([
        row.id,
      ]);
    });
  });
});
