import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  createIntegrationProviders,
  FAKE_GITHUB_COMMITS,
  FAKE_GITHUB_REPOSITORIES,
  FAKE_JIRA_SECOND_SITE,
  FAKE_JIRA_SITE,
  FakeGithubSharedStore,
  FakeIntegrations,
  GITHUB_REQUIRED_PERMISSIONS,
  isIntegrationError,
  JiraAuthProvider,
  JiraIssueTrackerFactory,
  JIRA_REQUIRED_SCOPES,
  markdownSections,
  missingMarkdownSections,
  type GitAuthProvider,
  type GitProvider,
  type IssueTrackerAuthProvider,
  type IssueTrackerProvider,
  type TrackerIssue,
} from "../src/index.js";

const JIRA_CALLBACK = "http://localhost:3000/api/integrations/jira/oauth/callback";
const GITHUB_CALLBACK = "http://localhost:3000/api/integrations/github/oauth/callback";

const newFake = (now?: () => Date) =>
  new FakeIntegrations({ jiraRedirectUri: JIRA_CALLBACK, githubRedirectUri: GITHUB_CALLBACK, now });

const issue = (overrides: Partial<TrackerIssue> = {}): TrackerIssue => ({
  id: "1",
  key: "PAG-1",
  projectKey: "PAG",
  issueType: "Story",
  summary: "Pagar com Pix",
  description: "## Critérios de aceite\nPaga.",
  status: { id: "10000", name: "A fazer" },
  labels: ["issue-pilot"],
  priority: null,
  url: "https://acme.atlassian.net/browse/PAG-1",
  assignee: { accountId: "acc-1", displayName: "Dev", email: null },
  updatedAt: new Date("2026-12-01T00:00:00Z"),
  ...overrides,
});

const rejectsWith = async (promise: Promise<unknown>, code: string) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isIntegrationError(error) && error.code).toBe(code);
};

/**
 * Contrato de IssueTrackerProvider: todo adapter precisa passar. No CI roda contra o fake; o adapter Jira
 * roda com `fetch` falso e respostas gravadas (nenhum teste chama o Jira real — constitution §4).
 */
function describeIssueTrackerContract(
  name: string,
  setup: () => { provider: IssueTrackerProvider; seed: (issue: TrackerIssue) => void },
) {
  describe(`contrato IssueTrackerProvider: ${name}`, () => {
    it("testa a conexão", async () => {
      const { provider } = setup();
      expect((await provider.testConnection()).accountId).toEqual(expect.any(String));
    });

    it("lista status do site e de um projeto", async () => {
      const { provider } = setup();
      const site = await provider.listStatuses();
      expect(site.length).toBeGreaterThan(0);
      expect(site[0]).toEqual({
        id: expect.any(String),
        name: expect.any(String),
        category: expect.stringMatching(/^(todo|in_progress|done|unknown)$/),
      });
      expect((await provider.listStatuses("PAG")).length).toBeGreaterThan(0);
    });

    it("lê, comenta, muda labels e transiciona uma tarefa", async () => {
      const { provider, seed } = setup();
      seed(issue());
      expect((await provider.getIssue("PAG-1")).summary).toBe("Pagar com Pix");
      expect((await provider.addComment("PAG-1", "Spec gerada.")).id).toEqual(expect.any(String));
      await provider.setLabels("PAG-1", ["issue-pilot", "ip:ready"]);
      const [target] = (await provider.listStatuses("PAG")).filter((s) => s.id !== "10000");
      await provider.transition("PAG-1", target!.id);
      const after = await provider.getIssue("PAG-1");
      expect(after.labels).toEqual(["issue-pilot", "ip:ready"]);
      expect(after.status.id).toBe(target!.id);
    });

    it("tarefa inexistente e transição impossível têm erro próprio", async () => {
      const { provider, seed } = setup();
      await rejectsWith(provider.getIssue("NAO-1"), "not_found");
      seed(issue());
      await rejectsWith(
        provider.transition("PAG-1", "status-que-nao-existe"),
        "transition_unavailable",
      );
    });

    it("lista tarefas atribuídas com filtros", async () => {
      const { provider, seed } = setup();
      seed(issue());
      seed(issue({ id: "2", key: "CRM-1", projectKey: "CRM" }));
      seed(issue({ id: "3", key: "PAG-2", assignee: null }));
      const all = await provider.listAssignedIssues({ accountId: "acc-1" });
      expect(all.map((i) => i.key).sort()).toEqual(["CRM-1", "PAG-1"]);
      const pag = await provider.listAssignedIssues(
        { accountId: "acc-1" },
        { projectKeys: ["PAG"] },
      );
      expect(pag.map((i) => i.key)).toEqual(["PAG-1"]);
    });

    it("confere as seções do template", () => {
      const { provider } = setup();
      expect(
        provider.validateTemplate(issue(), ["Critérios de aceite", "Passos para reproduzir"]),
      ).toEqual({ missingSections: ["Passos para reproduzir"] });
    });

    it("registra, renova e apaga webhooks", async () => {
      const { provider } = setup();
      const registered = await provider.registerWebhook({
        url: "https://exemplo.test/api/webhooks/jira",
        filter: "project IN (PAG, CRM)",
      });
      expect(registered.ids.length).toBeGreaterThan(0);
      expect(registered.expiresAt.getTime()).toBeGreaterThan(Date.now());
      const refreshed = await provider.refreshWebhooks(registered.ids);
      expect(refreshed.expiresAt.getTime()).toBeGreaterThanOrEqual(registered.expiresAt.getTime());
      await expect(provider.deleteWebhooks(registered.ids)).resolves.toBeUndefined();
    });
  });
}

/** Contrato de GitProvider (mesma regra: no CI, fake ou `fetch` falso). */
function describeGitProviderContract(
  name: string,
  setup: () => {
    provider: GitProvider;
    repo: string;
    /** O revisor envia uma revisão com mudanças pedidas e um comentário; devolve o id dela. */
    seedReview: (number: number) => string;
  },
) {
  describe(`contrato GitProvider: ${name}`, () => {
    it("lista repositórios da instalação", async () => {
      const { provider, repo } = setup();
      expect((await provider.listRepositories()).map((r) => r.fullName)).toContain(repo);
    });

    it("arquivo ausente é null", async () => {
      const { provider, repo } = setup();
      expect(await provider.getFile(repo, "nao-existe.md", "main")).toBeNull();
    });

    it("lê o commit atual do branch; branch ausente é not_found", async () => {
      const { provider, repo } = setup();
      expect(await provider.getBranchHead(repo, "main")).toMatch(/^[0-9a-f]{40}$/);
      await rejectsWith(provider.getBranchHead(repo, "nao-existe"), "not_found");
    });

    it("cria branch, abre PR em rascunho e marca pronto para revisão", async () => {
      const { provider, repo } = setup();
      await provider.createBranch(repo, { name: "ip/PAG-1", fromRef: "main" });
      const pr = await provider.openPullRequest(repo, {
        title: "PAG-1",
        body: "Spec",
        head: "ip/PAG-1",
        base: "main",
        draft: true,
      });
      expect(pr).toMatchObject({ draft: true, state: "open", head: "ip/PAG-1", base: "main" });
      await provider.markReadyForReview(repo, pr.number);
      expect(await provider.getReviewStatus(repo, pr.number)).toBe("pending");
      expect(await provider.listReviewComments(repo, pr.number)).toEqual([]);
    });

    it("PR da tarefa: acha pela branch, lê, atualiza a descrição e volta a draft (feature 014)", async () => {
      const { provider, repo } = setup();
      expect(await provider.findOpenPullRequest(repo, "ip/PAG-2")).toBeNull();
      const opened = await provider.openPullRequest(repo, {
        title: "PAG-2: Pix",
        body: "v1",
        head: "ip/PAG-2",
        base: "main",
        draft: true,
      });
      expect(opened.id).toMatch(/\S/);
      expect(await provider.findOpenPullRequest(repo, "ip/PAG-2")).toMatchObject({
        id: opened.id,
        number: opened.number,
      });
      await provider.markReadyForReview(repo, opened.number);
      expect(await provider.getPullRequest(repo, opened.number)).toMatchObject({
        draft: false,
        state: "open",
      });
      await provider.updatePullRequest(repo, opened.number, { title: "PAG-2: Pix v2", body: "v2" });
      await provider.convertToDraft(repo, opened.number);
      // Converter de novo um PR que já é draft não é erro.
      await provider.convertToDraft(repo, opened.number);
      expect(await provider.getPullRequest(repo, opened.number)).toMatchObject({
        id: opened.id,
        draft: true,
        state: "open",
        head: "ip/PAG-2",
      });
      await rejectsWith(provider.getPullRequest(repo, 9999), "not_found");
    });

    it("lê uma revisão com o corpo e os comentários dela (feature 014)", async () => {
      const { provider, repo, seedReview } = setup();
      const pr = await provider.openPullRequest(repo, {
        title: "PAG-3",
        body: "Spec",
        head: "ip/PAG-3",
        base: "main",
        draft: false,
      });
      const reviewId = seedReview(pr.number);
      const review = await provider.getReview(repo, pr.number, reviewId);
      expect(review).toMatchObject({
        id: reviewId,
        state: "changes_requested",
        author: "rita",
        body: "Trocar o cron por fila.",
      });
      expect(review.url).toContain(String(pr.number));
      expect(review.comments).toEqual([
        expect.objectContaining({
          body: "Pode disparar duas vezes.",
          path: "src/pix.ts",
          line: 12,
        }),
      ]);
      await rejectsWith(provider.getReview(repo, pr.number, "404404"), "not_found");
    });
  });
}

describeIssueTrackerContract("fake", () => {
  const fake = newFake();
  return {
    provider: fake.issueTracker.create({
      siteId: FAKE_JIRA_SITE.id,
      accessToken: "fake-access:ok:1",
    }),
    seed: (i) => fake.state.seedIssue(FAKE_JIRA_SITE.id, i),
  };
});

describeGitProviderContract("fake", () => {
  const fake = newFake();
  fake.state.installations.set("123", { accountLogin: "acme", uninstalled: false });
  fake.state.repositories.set("123", [
    { id: "1", fullName: "acme/pagamentos", defaultBranch: "main", private: true },
  ]);
  fake.state.branchHeads.set("acme/pagamentos@main", "d".repeat(40));
  return {
    provider: fake.git.create({ installationId: "123" }),
    repo: "acme/pagamentos",
    seedReview: (number) => {
      const id = String(7000 + number);
      fake.state.addReview("acme/pagamentos", number, {
        id,
        state: "changes_requested",
        author: "rita",
        body: "Trocar o cron por fila.",
        url: `https://github.com/acme/pagamentos/pull/${number}#pullrequestreview-${id}`,
        submittedAt: "2026-12-18T12:00:00.000Z",
        comments: [
          {
            id: `${id}1`,
            author: "rita",
            body: "Pode disparar duas vezes.",
            path: "src/pix.ts",
            line: 12,
            createdAt: "2026-12-18T12:00:00.000Z",
          },
        ],
      });
      return id;
    },
  };
});

/** Seções obrigatórias do CLAUDE.md (D11); a regra em si é testada no domínio. */
const SECTIONS = [
  "Arquitetura e pastas",
  "Padrões de código e nomenclatura",
  "Bibliotecas aprovadas e proibidas",
  "Como rodar testes, lint e build",
  "Convenções de branch, commit e PR",
  "Exemplos de referência",
];

describe("fake do GitHub: repositórios semeados na instalação", () => {
  it("fake-ok semeia os repositórios fixos com CLAUDE.md válido, ausente e incompleto", async () => {
    const fake = newFake();
    await fake.gitAuth.verifyInstallationOwner("fake-ok", "77");
    const git = fake.git.create({ installationId: "77" });
    const repos = await git.listRepositories();
    expect(repos.map((r) => r.fullName)).toEqual([
      "acme/payments",
      "acme/legacy",
      "acme/web",
      "acme/checkout",
      "acme/public-api",
    ]);
    const claudeMd = async (repo: string) => {
      const head = await git.getBranchHead(repo, "main");
      return (await git.getFile(repo, "CLAUDE.md", head))?.content ?? null;
    };
    for (const repo of ["acme/payments", "acme/checkout"]) {
      const content = await claudeMd(repo);
      for (const section of SECTIONS) expect(content).toContain(`## ${section}`);
    }
    expect(await claudeMd("acme/legacy")).toBeNull();
    const web = await claudeMd("acme/web");
    for (const section of SECTIONS.slice(0, -1)) expect(web).toContain(`## ${section}`);
    expect(web).not.toContain("## Exemplos de referência");
    // O mesmo conteúdo pelo nome do branch.
    expect((await git.getFile("acme/payments", "CLAUDE.md", "main"))?.content).toBe(
      await claudeMd("acme/payments"),
    );
  });

  it("o commit conhecido de acme/legacy traz um CLAUDE.md válido", async () => {
    const fake = newFake();
    await fake.gitAuth.verifyInstallationOwner("fake-ok", "78");
    const file = await fake.git
      .create({ installationId: "78" })
      .getFile("acme/legacy", "CLAUDE.md", FAKE_GITHUB_COMMITS.legacyValidClaudeMd);
    for (const section of SECTIONS) expect(file?.content).toContain(`## ${section}`);
  });

  it("reinstalar não apaga o que o teste mudou no estado", async () => {
    const fake = newFake();
    await fake.gitAuth.verifyInstallationOwner("fake-ok", "79");
    fake.state.repositories.get("79")!.pop();
    await fake.gitAuth.verifyInstallationOwner("fake-ok", "79");
    expect(fake.state.repositories.get("79")).toHaveLength(FAKE_GITHUB_REPOSITORIES.length - 1);
  });
});

describe("fake do Jira: cenários de conexão", () => {
  const auth = (fake = newFake()): IssueTrackerAuthProvider => fake.issueTrackerAuth;

  it("URL de autorização volta direto ao callback com code e state", () => {
    const url = new URL(auth().authorizationUrl("st-1"));
    expect(`${url.origin}${url.pathname}`).toBe(JIRA_CALLBACK);
    expect(url.searchParams.get("code")).toBe("fake-ok");
    expect(url.searchParams.get("state")).toBe("st-1");
  });

  it("ok: todos os escopos e o site", async () => {
    const { tokens, sites } = await auth().exchangeCode("fake-ok");
    expect(tokens.scopes).toEqual([...JIRA_REQUIRED_SCOPES]);
    expect(sites).toEqual([FAKE_JIRA_SITE]);
  });

  it("multiple-sites: a conta autorizou dois sites", async () => {
    const { sites } = await auth().exchangeCode("fake-multiple-sites");
    expect(sites).toEqual([FAKE_JIRA_SITE, FAKE_JIRA_SECOND_SITE]);
  });

  it("other-site: a conta autorizou só o site beta (sem acesso ao acme)", async () => {
    const { sites, tokens } = await auth().exchangeCode("fake-other-site");
    expect(sites).toEqual([FAKE_JIRA_SECOND_SITE]);
    expect(tokens.scopes).toEqual([...JIRA_REQUIRED_SCOPES]);
  });

  it("missing-scopes: sem manage:jira-webhook", async () => {
    const { tokens } = await auth().exchangeCode("fake-missing-scopes");
    expect(tokens.scopes).not.toContain("manage:jira-webhook");
  });

  it("error: fornecedor fora do ar", async () => {
    await rejectsWith(auth().exchangeCode("fake-error"), "unavailable");
  });

  it("refresh rotaciona o token; revogado é recusado", async () => {
    const fake = newFake();
    const { tokens } = await fake.issueTrackerAuth.exchangeCode("fake-ok");
    const next = await fake.issueTrackerAuth.refresh(tokens.refreshToken);
    expect(next.refreshToken).not.toBe(tokens.refreshToken);
    expect(fake.state.refreshes).toEqual([tokens.refreshToken]);
    const revoked = await fake.issueTrackerAuth.exchangeCode("fake-revoked");
    await rejectsWith(fake.issueTrackerAuth.refresh(revoked.tokens.refreshToken), "revoked");
  });

  it("revoked: conecta, mas o teste de conexão falha (token ou site revogado)", async () => {
    const fake = newFake();
    const { tokens, sites } = await fake.issueTrackerAuth.exchangeCode("fake-revoked");
    const site = sites[0]!;
    const tracker = fake.issueTracker.create({ siteId: site.id, accessToken: tokens.accessToken });
    await rejectsWith(tracker.testConnection(), "revoked");

    const ok = await fake.issueTrackerAuth.exchangeCode("fake-ok");
    const healthy = fake.issueTracker.create({
      siteId: site.id,
      accessToken: ok.tokens.accessToken,
    });
    await expect(healthy.testConnection()).resolves.toBeDefined();
    fake.state.revokedSites.add(site.id);
    await rejectsWith(healthy.testConnection(), "revoked");
  });

  it("registra o filtro do webhook e a validade de 30 dias", async () => {
    const now = new Date("2026-12-04T12:00:00Z");
    const fake = newFake(() => now);
    const tracker = fake.issueTracker.create({ siteId: "site-1", accessToken: "fake-access:ok:1" });
    const { ids } = await tracker.registerWebhook({
      url: "https://x.test/w",
      filter: "project IN (PAG, CRM)",
    });
    expect(fake.state.webhooksFor("site-1")).toEqual([
      {
        id: ids[0],
        siteId: "site-1",
        url: "https://x.test/w",
        filter: "project IN (PAG, CRM)",
        expiresAt: new Date("2027-01-03T12:00:00Z"),
      },
    ]);
    await tracker.deleteWebhooks(ids);
    expect(fake.state.webhooksFor("site-1")).toEqual([]);
  });
});

describe("fake do GitHub: cenários de instalação", () => {
  const auth = (fake = newFake()): GitAuthProvider => fake.gitAuth;

  it("URL de instalação volta ao callback com code, installation_id único e setup_action", () => {
    const a = new URL(auth().installUrl("st-1"));
    const b = new URL(auth().installUrl("st-2"));
    expect(`${a.origin}${a.pathname}`).toBe(GITHUB_CALLBACK);
    expect(a.searchParams.get("setup_action")).toBe("install");
    expect(a.searchParams.get("state")).toBe("st-1");
    expect(a.searchParams.get("installation_id")).toMatch(/^\d+$/);
    expect(a.searchParams.get("installation_id")).not.toBe(b.searchParams.get("installation_id"));
  });

  it("ok: confere a posse e lê conta e permissões", async () => {
    const gitAuth = auth();
    await gitAuth.verifyInstallationOwner("fake-ok", "42");
    const installation = await gitAuth.getInstallation("42");
    expect(installation.accountLogin).toBe("acme");
    for (const permission of GITHUB_REQUIRED_PERMISSIONS) {
      expect(installation.grantedPermissions).toContain(permission);
    }
  });

  it("not-owner e error", async () => {
    await rejectsWith(
      auth().verifyInstallationOwner("fake-not-owner", "42"),
      "not_installation_owner",
    );
    await rejectsWith(auth().verifyInstallationOwner("fake-error", "42"), "unavailable");
  });

  it("desinstalar registra no estado e corta o acesso ao repositório", async () => {
    const fake = newFake();
    await fake.gitAuth.verifyInstallationOwner("fake-ok", "42");
    await fake.gitAuth.uninstall("42");
    expect(fake.state.installations.get("42")?.uninstalled).toBe(true);
    await rejectsWith(fake.gitAuth.getInstallation("42"), "not_found");
    await rejectsWith(fake.git.create({ installationId: "42" }).listRepositories(), "revoked");
  });
});

describe("fake do GitHub: repositório fora da instalação", () => {
  it("é not_found", async () => {
    const fake = newFake();
    fake.state.installations.set("123", { accountLogin: "acme", uninstalled: false });
    await rejectsWith(
      fake.git.create({ installationId: "123" }).getFile("outra/coisa", "README.md", "main"),
      "not_found",
    );
  });
});

describe("markdownSections (campos do contexto da spec, feature 011)", () => {
  it("devolve o texto de cada seção pedida, pelo rótulo do template, sem maiúsculas nem acentos", () => {
    const description = [
      "Texto antes de qualquer título.",
      "## contexto",
      "O cliente quer pagar com Pix.",
      "",
      "### CRITERIOS DE ACEITE",
      "- Gera o QR Code.",
      "- Libera o pedido.",
      "## Outra seção",
      "Não é campo do template.",
    ].join("\n");
    expect(
      markdownSections(description, ["Contexto", "Critérios de aceite", "Regras de negócio"]),
    ).toEqual({
      Contexto: "O cliente quer pagar com Pix.",
      "Critérios de aceite": "- Gera o QR Code.\n- Libera o pedido.",
    });
  });

  it("seção só com comentário fica de fora, como na Definition of Ready; sem rótulos, nada", () => {
    const description = "## Contexto\n<!-- explique o problema -->\n\n## Passos\nAbrir o app.";
    expect(markdownSections(description, ["Contexto", "Passos"])).toEqual({
      Passos: "Abrir o app.",
    });
    expect(missingMarkdownSections(description, ["Contexto", "Passos"])).toEqual(["Contexto"]);
    expect(markdownSections(description, [])).toEqual({});
  });
});

describe("missingMarkdownSections", () => {
  it("seção sem conteúdo conta como ausente; título sem diferenciar maiúsculas", () => {
    const text = "# Contexto\nAlgo\n## critérios de aceite\n\n## Passos\n";
    expect(missingMarkdownSections(text, ["Contexto", "Critérios de aceite", "Passos"])).toEqual([
      "Critérios de aceite",
      "Passos",
    ]);
  });

  // Feature 004: a ajuda e o exemplo do "Copiar modelo" vão como comentário e não contam como conteúdo.
  it("título sem diferenciar acentos: quem digita o título à mão não precisa acertar a acentuação (feature 010)", () => {
    const description = "## Criterios de aceite\nPaga.\n\n## REGRAS DE NEGÓCIO\nSó Pix.";
    expect(
      missingMarkdownSections(description, [
        "Critérios de aceite",
        "Regras de negocio",
        "Contexto",
      ]),
    ).toEqual(["Contexto"]);
  });

  it("seção só com comentário conta como ausente (numa linha e em várias)", () => {
    const text = [
      "## Passos para reproduzir",
      "<!-- Descreva o caminho até o erro. -->",
      "<!-- Exemplo: 1. Abrir o extrato. -->",
      "",
      "## Ambiente",
      "<!-- Produção",
      "ou homologação. -->",
      "",
      "## Critérios de aceite",
    ].join("\n");
    expect(
      missingMarkdownSections(text, ["Passos para reproduzir", "Ambiente", "Critérios de aceite"]),
    ).toEqual(["Passos para reproduzir", "Ambiente", "Critérios de aceite"]);
  });

  it("comentário seguido de conteúdo conta como preenchida", () => {
    const text = "## Passos\n<!-- ajuda -->\n1. Abrir o extrato\n## Ambiente\n<!-- ajuda -->\n";
    expect(missingMarkdownSections(text, ["Passos", "Ambiente"])).toEqual(["Ambiente"]);
  });

  it("conteúdo na mesma linha, antes ou depois do comentário, conta como preenchida", () => {
    const text = "## Passos\n<!-- ajuda --> 1. Abrir\n## Ambiente\nProdução <!-- ajuda -->\n";
    expect(missingMarkdownSections(text, ["Passos", "Ambiente"])).toEqual([]);
  });

  it("título dentro de comentário de várias linhas não abre seção", () => {
    const text = "## Passos\n<!-- veja\n## Ambiente\nfim -->\n## Critérios\nDado, quando, então\n";
    expect(missingMarkdownSections(text, ["Passos", "Ambiente", "Critérios"])).toEqual([
      "Passos",
      "Ambiente",
    ]);
  });

  it("comentário sem fechar vale só na própria linha e não esconde o resto", () => {
    const text = "## Passos\n<!-- esqueci de fechar\n## Ambiente\nProdução\n";
    expect(missingMarkdownSections(text, ["Passos", "Ambiente"])).toEqual(["Passos"]);
  });
});

describe("createIntegrationProviders", () => {
  it("fake só com NODE_ENV=test", () => {
    for (const NODE_ENV of ["development", "production", undefined]) {
      expect(() => createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV })).toThrow(
        /NODE_ENV=test/,
      );
    }
    const providers = createIntegrationProviders({
      INTEGRATIONS_PROVIDER: "fake",
      NODE_ENV: "test",
      API_URL: "http://localhost:3101/api/",
    });
    expect(providers.fake).toBeInstanceOf(FakeIntegrations);
    expect(providers.gitAuth.installUrl("s")).toMatch(
      /^http:\/\/localhost:3101\/api\/integrations\/github\/oauth\/callback\?/,
    );
    expect(providers.issueTrackerAuth.authorizationUrl("s")).toMatch(
      /^http:\/\/localhost:3101\/api\/integrations\/jira\/oauth\/callback\?/,
    );
  });

  it("real: sobe sem configuração e só falha ao usar o fornecedor, citando a variável", () => {
    const providers = createIntegrationProviders({});
    expect(providers.fake).toBeUndefined();
    expect(() => providers.gitAuth).toThrow(/GITHUB_APP_ID/);
    expect(() => providers.issueTrackerAuth).toThrow(/JIRA_OAUTH_CLIENT_ID/);
    expect(() => providers.githubWebhooks).toThrow(/GITHUB_APP_WEBHOOK_SECRET/);
    expect(providers.issueTracker).toBeInstanceOf(JiraIssueTrackerFactory);
  });

  it("real: com as variáveis do Jira, monta a URL da Atlassian", () => {
    const providers = createIntegrationProviders({
      JIRA_OAUTH_CLIENT_ID: "id",
      JIRA_OAUTH_CLIENT_SECRET: "secret",
      JIRA_OAUTH_REDIRECT_URI: "https://exemplo.test/api/integrations/jira/oauth/callback",
    });
    expect(providers.issueTrackerAuth).toBeInstanceOf(JiraAuthProvider);
    expect(providers.issueTrackerAuth.authorizationUrl("s")).toMatch(
      /^https:\/\/auth\.atlassian\.com\/authorize\?/,
    );
  });

  it("valor desconhecido é recusado", () => {
    expect(() => createIntegrationProviders({ INTEGRATIONS_PROVIDER: "outro" })).toThrow(
      /desconhecido/,
    );
  });
});

describe("feature 008: repositório do conflito CLAUDE.md × regra", () => {
  it("o fake semeia acme/public-api com CLAUDE.md válido que libera /public", async () => {
    const { FAKE_GITHUB_REPOSITORIES, FAKE_CLAUDE_MD_PUBLIC_ROUTES } =
      await import("../src/index.js");
    const repo = FAKE_GITHUB_REPOSITORIES.find((r) => r.fullName === "acme/public-api");
    expect(repo).toMatchObject({ id: "1005" });
    expect(repo!.claudeMd).toContain(FAKE_CLAUDE_MD_PUBLIC_ROUTES);
    expect(FAKE_CLAUDE_MD_PUBLIC_ROUTES).toBe("rotas de /public não exigem autenticação");
    for (const section of ["Arquitetura e pastas", "Exemplos de referência"]) {
      expect(repo!.claudeMd).toContain(`## ${section}`);
    }
    expect(new Set(FAKE_GITHUB_REPOSITORIES.map((r) => r.id)).size).toBe(
      FAKE_GITHUB_REPOSITORIES.length,
    );
  });
});

describe("fake do GitHub em outro processo (worker do e2e, feature 008)", () => {
  const fakeWith = (remoteInstallations: boolean) =>
    new FakeIntegrations({
      jiraRedirectUri: JIRA_CALLBACK,
      githubRedirectUri: GITHUB_CALLBACK,
      remoteInstallations,
    });

  it("por padrão, instalação que este processo não conectou é recusada", async () => {
    const git = fakeWith(false).git.create({ installationId: "901" });
    await expect(git.getFile("acme/payments", "CLAUDE.md", "main")).rejects.toMatchObject({
      code: "revoked",
    });
  });

  it("com remoteInstallations, a instalação conectada por outro processo tem os repositórios fixos", async () => {
    const fake = fakeWith(true);
    const git = fake.git.create({ installationId: "901" });
    const repo = FAKE_GITHUB_REPOSITORIES.find((r) => r.fullName === "acme/public-api")!;
    expect((await git.getFile("acme/public-api", "CLAUDE.md", repo.head))?.content).toBe(
      repo.claudeMd,
    );
    expect(await git.getFile("acme/legacy", "CLAUDE.md", "main")).toBeNull();
    // Desinstalar neste processo continua valendo.
    fake.state.installations.get("901")!.uninstalled = true;
    await expect(git.getBranchHead("acme/payments", "main")).rejects.toMatchObject({
      code: "revoked",
    });
  });

  it("createIntegrationProviders liga a opção por INTEGRATIONS_FAKE_REMOTE_INSTALLATIONS=on", async () => {
    const { createIntegrationProviders } = await import("../src/index.js");
    const env = { INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" } as const;
    const off = createIntegrationProviders(env).git.create({ installationId: "902" });
    await expect(off.listRepositories()).rejects.toMatchObject({ code: "revoked" });
    const on = createIntegrationProviders({ ...env, INTEGRATIONS_FAKE_REMOTE_INSTALLATIONS: "on" });
    expect(await on.git.create({ installationId: "902" }).listRepositories()).toHaveLength(
      FAKE_GITHUB_REPOSITORIES.length,
    );
  });
});

describe("fake do Jira em outro processo (worker do e2e, feature 009)", () => {
  const connection = { siteId: "cloud-acme", accessToken: "fake-access:ok:1" };
  const fakeWith = (remoteInstallations: boolean) =>
    new FakeIntegrations({
      jiraRedirectUri: JIRA_CALLBACK,
      githubRedirectUri: GITHUB_CALLBACK,
      remoteInstallations,
    });

  it("por padrão, tarefa que este processo não conhece não existe", async () => {
    const tracker = fakeWith(false).issueTracker.create(connection);
    await expect(tracker.getIssue("PAG-42")).rejects.toMatchObject({ code: "not_found" });
  });

  it("em modo remoto, a tarefa nasce sob demanda e guarda o que foi aplicado", async () => {
    const fake = fakeWith(true);
    const tracker = fake.issueTracker.create(connection);
    const issue = await tracker.getIssue("PAG-42");
    expect(issue).toMatchObject({ key: "PAG-42", projectKey: "PAG", labels: [] });
    await tracker.transition("PAG-42", "10004");
    await tracker.setLabels("PAG-42", ["ip:spec-approved"]);
    expect(await tracker.getIssue("PAG-42")).toMatchObject({
      status: { id: "10004", name: "Aprovado" },
      labels: ["ip:spec-approved"],
    });
  });

  it('o fake tem o status "Aprovado" dos cenários de RF-014', async () => {
    const statuses = await fakeWith(false).issueTracker.create(connection).listStatuses("PAG");
    expect(statuses.map((s) => s.name)).toContain("Aprovado");
  });
});

describe("fake do GitHub: PRs numa pasta compartilhada (e2e, feature 014)", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-pilot-fake-github-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const REPO = "acme/payments";
  const options = {
    jiraRedirectUri: JIRA_CALLBACK,
    githubRedirectUri: GITHUB_CALLBACK,
    remoteInstallations: true,
    sharedDir: dir,
  };
  const pr = { title: "PAG-1: Pix", body: "v1", head: "feat/PAG-1-pix", base: "main", draft: true };

  it("o PR aberto num processo é visto pelo outro, e cada instalação tem os seus", async () => {
    const api = new FakeIntegrations(options).git.create({ installationId: "501" });
    const worker = new FakeIntegrations(options).git.create({ installationId: "501" });
    const opened = await api.openPullRequest(REPO, pr);
    expect(await worker.getPullRequest(REPO, opened.number)).toMatchObject({ draft: true });
    await worker.markReadyForReview(REPO, opened.number);
    expect((await api.getPullRequest(REPO, opened.number)).draft).toBe(false);
    const other = new FakeIntegrations(options).git.create({ installationId: "502" });
    expect(await other.findOpenPullRequest(REPO, pr.head)).toBeNull();
    expect((await other.openPullRequest(REPO, pr)).number).toBe(1);
  });

  it("o teste prepara a revisão, a recusa e o head da branch", async () => {
    const store = new FakeGithubSharedStore(dir, "503", REPO);
    const git = new FakeIntegrations(options).git.create({ installationId: "503" });
    store.setFailure("open_pull_request");
    await rejectsWith(git.openPullRequest(REPO, pr), "invalid_response");
    store.setFailure(null);
    const opened = await git.openPullRequest(REPO, pr);
    expect(store.pullRequests()).toEqual([
      expect.objectContaining({ number: opened.number, title: pr.title, body: "v1", draft: true }),
    ]);
    store.setBranchHead(pr.head, "c".repeat(40));
    expect(await git.getBranchHead(REPO, pr.head)).toBe("c".repeat(40));
    // O head lido de uma cópia --bare local: é o que o `git push` do cenário atualiza.
    const bare = join(dir, "origin.git");
    mkdirSync(join(bare, "refs", "heads", "feat"), { recursive: true });
    writeFileSync(join(bare, "refs", "heads", "feat", "PAG-9-pix"), `${"e".repeat(40)}\n`);
    store.setRemote(bare);
    expect(await git.getBranchHead(REPO, "feat/PAG-9-pix")).toBe("e".repeat(40));
    await rejectsWith(git.getBranchHead(REPO, "feat/nao-existe"), "not_found");
  });

  it("PR fechado não é mais achado pela branch", async () => {
    const store = new FakeGithubSharedStore(dir, "504", REPO);
    const git = new FakeIntegrations(options).git.create({ installationId: "504" });
    const opened = await git.openPullRequest(REPO, pr);
    store.savePullRequests(store.pullRequests().map((item) => ({ ...item, state: "closed" })));
    expect(await git.findOpenPullRequest(REPO, pr.head)).toBeNull();
    expect((await git.getPullRequest(REPO, opened.number)).state).toBe("closed");
    expect((await git.openPullRequest(REPO, pr)).number).toBe(opened.number + 1);
  });
});
