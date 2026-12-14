// Fake do Jira com pasta compartilhada (feature 010): no e2e, a API, o worker e o teste são processos
// diferentes e precisam ver as mesmas tarefas e os mesmos comentários.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createIntegrationProviders,
  FAKE_JIRA_SITE,
  FakeIntegrations,
  FakeJiraSharedStore,
  isIntegrationError,
  type TrackerIssue,
} from "../src/index.js";

const CALLBACKS = {
  jiraRedirectUri: "http://localhost:3000/api/integrations/jira/oauth/callback",
  githubRedirectUri: "http://localhost:3000/api/integrations/github/oauth/callback",
};

const issue = (overrides: Partial<TrackerIssue> = {}): TrackerIssue => ({
  id: "10042",
  key: "PAG-42",
  projectKey: "PAG",
  issueType: "Story",
  summary: "Pagar com Pix",
  description: "## Contexto\nPix.",
  status: { id: "10000", name: "A fazer" },
  labels: ["issue-pilot"],
  priority: "High",
  url: "https://acme.atlassian.net/browse/PAG-42",
  assignee: { accountId: "acc-ana", displayName: "Ana", email: "ana@acme.com" },
  updatedAt: new Date("2026-12-10T12:00:00.000Z"),
  ...overrides,
});

describe("fake do Jira com pasta compartilhada", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ip-fake-jira-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const tracker = (accessToken: string, options: { remote?: boolean } = {}) =>
    new FakeIntegrations({
      ...CALLBACKS,
      sharedDir: dir,
      remoteInstallations: options.remote,
    }).issueTracker.create({ siteId: FAKE_JIRA_SITE.id, accessToken });

  it("dois processos (duas instâncias) veem a mesma tarefa, com data, prioridade e endereço", async () => {
    const store = new FakeJiraSharedStore(dir, FAKE_JIRA_SITE.id, "acme1");
    store.writeIssue(issue());
    const read = await tracker("fake-access:ok.acme1:1").getIssue("PAG-42");
    expect(read).toEqual(issue());
    expect(read.updatedAt).toBeInstanceOf(Date);
  });

  it("o que um processo muda (labels, status, comentário) o outro lê", async () => {
    const store = new FakeJiraSharedStore(dir, FAKE_JIRA_SITE.id, "acme1");
    store.writeIssue(issue());
    const worker = tracker("fake-access:ok.acme1:1");
    await worker.setLabels("PAG-42", ["issue-pilot", "ip:ready"]);
    await worker.transition("PAG-42", "10001");
    await worker.addComment("PAG-42", "Faltam os campos: Critérios de aceite.");
    const api = tracker("fake-access:ok.acme1:2");
    expect(await api.getIssue("PAG-42")).toMatchObject({
      labels: ["issue-pilot", "ip:ready"],
      status: { id: "10001" },
    });
    expect(store.comments("PAG-42").map((comment) => comment.body)).toEqual([
      "Faltam os campos: Critérios de aceite.",
    ]);
  });

  it("como o Jira, transição, labels e comentário mudam o updatedAt da tarefa (feature 011)", async () => {
    const store = new FakeJiraSharedStore(dir, FAKE_JIRA_SITE.id, "acme1");
    store.writeIssue(issue());
    let clock = new Date("2026-12-11T10:00:00.000Z");
    const worker = new FakeIntegrations({
      ...CALLBACKS,
      sharedDir: dir,
      now: () => clock,
    }).issueTracker.create({ siteId: FAKE_JIRA_SITE.id, accessToken: "fake-access:ok.acme1:1" });
    const updatedAt = async () => (await worker.getIssue("PAG-42")).updatedAt.toISOString();

    await worker.transition("PAG-42", "10001");
    expect(await updatedAt()).toBe("2026-12-11T10:00:00.000Z");
    clock = new Date("2026-12-11T10:01:00.000Z");
    await worker.setLabels("PAG-42", ["issue-pilot", "ip:spec_review"]);
    expect(await updatedAt()).toBe("2026-12-11T10:01:00.000Z");
    clock = new Date("2026-12-11T10:02:00.000Z");
    await worker.addComment("PAG-42", "Spec v1 pronta.");
    expect(await updatedAt()).toBe("2026-12-11T10:02:00.000Z");
  });

  it("o comentário gravado por um processo é lido pelo outro, mais recentes primeiro (feature 011)", async () => {
    const store = new FakeJiraSharedStore(dir, FAKE_JIRA_SITE.id, "acme1");
    store.writeIssue(issue());
    // Comentário do PO, escrito direto na pasta (como o teste faz), e um do worker.
    store.addComment("PAG-42", {
      id: "c-1",
      body: "O prazo mudou.",
      author: "PO Bia",
      createdAt: "2026-12-10T12:00:00.000Z",
    });
    await tracker("fake-access:ok.acme1:1").addComment("PAG-42", "Faltam os campos: Contexto.");
    const comments = await tracker("fake-access:ok.acme1:2").listComments("PAG-42");
    expect(comments.map((comment) => [comment.author, comment.body])).toEqual([
      ["Admin Acme", "Faltam os campos: Contexto."],
      ["PO Bia", "O prazo mudou."],
    ]);
    expect(comments[1]!.createdAt).toEqual(new Date("2026-12-10T12:00:00.000Z"));
    expect(
      await tracker("fake-access:ok.acme1:2").listComments("PAG-42", { limit: 1 }),
    ).toHaveLength(1);
    // Outro espaço não enxerga; tarefa que não existe é not_found.
    await expect(tracker("fake-access:ok.outro:1").listComments("PAG-42")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("cada conexão só enxerga as tarefas do próprio espaço (o do código da conexão)", async () => {
    new FakeJiraSharedStore(dir, FAKE_JIRA_SITE.id, "acme1").writeIssue(issue());
    const other = tracker("fake-access:ok.globex9:1");
    const error = await other.getIssue("PAG-42").then(
      () => null,
      (e: unknown) => e,
    );
    expect(isIntegrationError(error) && error.code).toBe("not_found");
    expect(await other.listAssignedIssues({ accountId: "acc-ana" })).toEqual([]);
  });

  it("lista as tarefas atribuídas da pasta, com os filtros", async () => {
    const store = new FakeJiraSharedStore(dir, FAKE_JIRA_SITE.id, "acme1");
    store.writeIssue(issue());
    store.writeIssue(issue({ id: "10043", key: "PAG-43", labels: [] }));
    store.writeIssue(issue({ id: "10044", key: "FIN-7", projectKey: "FIN" }));
    store.writeIssue(
      issue({
        id: "10045",
        key: "PAG-45",
        assignee: { accountId: "acc-bia", displayName: "Bia", email: null },
      }),
    );
    const keys = (
      await tracker("fake-access:ok.acme1:1").listAssignedIssues(
        { accountId: "acc-ana" },
        { projectKeys: ["PAG"], labels: ["issue-pilot"] },
      )
    ).map((found) => found.key);
    expect(keys).toEqual(["PAG-42"]);
  });

  it("em modo remoto, a tarefa desconhecida nasce sob demanda e fica gravada na pasta", async () => {
    const created = await tracker("fake-access:ok:1", { remote: true }).getIssue("PAG-7");
    expect(created).toMatchObject({ key: "PAG-7", labels: [], priority: null });
    const again = await tracker("fake-access:ok:2").getIssue("PAG-7");
    expect(again.key).toBe("PAG-7");
  });

  it("o cenário do token continua valendo com o espaço (revogado, fora do ar)", async () => {
    new FakeJiraSharedStore(dir, FAKE_JIRA_SITE.id, "acme1").writeIssue(issue());
    for (const [token, code] of [
      ["fake-access:revoked.acme1:1", "revoked"],
      ["fake-access:unavailable.acme1:1", "unavailable"],
    ] as const) {
      const error = await tracker(token)
        .getIssue("PAG-42")
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(isIntegrationError(error) && error.code, token).toBe(code);
    }
  });

  it("o código da conexão leva o espaço ao token (fake-ok.acme1)", async () => {
    const fake = new FakeIntegrations({ ...CALLBACKS, sharedDir: dir });
    const { tokens, sites } = await fake.issueTrackerAuth.exchangeCode("fake-ok.acme1");
    expect(tokens.accessToken).toBe("fake-access:ok.acme1:1");
    expect(sites).toEqual([{ ...FAKE_JIRA_SITE }]);
    const refreshed = await fake.issueTrackerAuth.refresh(tokens.refreshToken);
    expect(refreshed.accessToken).toBe("fake-access:ok.acme1:2");
  });

  it("sem a pasta, nada muda: o estado fica na memória do processo", async () => {
    const fake = new FakeIntegrations(CALLBACKS);
    fake.state.seedIssue(FAKE_JIRA_SITE.id, issue());
    const provider = fake.issueTracker.create({
      siteId: FAKE_JIRA_SITE.id,
      accessToken: "fake-access:ok:1",
    });
    await provider.addComment("PAG-42", "oi");
    expect(fake.state.comments).toHaveLength(1);
    expect((await provider.getIssue("PAG-42")).priority).toBe("High");
  });

  it("INTEGRATIONS_FAKE_DIR só vale com o fake, que só sobe com NODE_ENV=test", async () => {
    const providers = createIntegrationProviders({
      NODE_ENV: "test",
      INTEGRATIONS_PROVIDER: "fake",
      INTEGRATIONS_FAKE_DIR: dir,
    });
    new FakeJiraSharedStore(dir, FAKE_JIRA_SITE.id, "acme1").writeIssue(issue());
    const read = await providers.issueTracker
      .create({ siteId: FAKE_JIRA_SITE.id, accessToken: "fake-access:ok.acme1:1" })
      .getIssue("PAG-42");
    expect(read.key).toBe("PAG-42");
    expect(() =>
      createIntegrationProviders({
        NODE_ENV: "production",
        INTEGRATIONS_PROVIDER: "real",
        INTEGRATIONS_FAKE_DIR: dir,
      }),
    ).toThrow("INTEGRATIONS_FAKE_DIR");
  });
});
