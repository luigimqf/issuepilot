// T17: POST /webhooks/github, recebimento mínimo da 003 (push no branch padrão revalida o CLAUDE.md).
import { createHmac, randomUUID } from "node:crypto";
import { repositoryListSchema, repositorySchema } from "@issue-pilot/contracts";
import { repositoriesRepo, webhookDeliveriesRepo } from "@issue-pilot/db";
import {
  FAKE_GITHUB_COMMITS,
  FAKE_GITHUB_REPOSITORIES,
  FAKE_WEBHOOK_SECRETS,
  IntegrationError,
  type GitProvider,
} from "@issue-pilot/integrations";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  oauthCallback,
  seedTenant,
  startOAuth,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const legacy = FAKE_GITHUB_REPOSITORIES.find((r) => r.fullName === "acme/legacy")!;

interface Setup {
  tenant: SeededTenant;
  installationId: string;
  repositoryId: string;
  projectId: string;
}

/** Tenant com o GitHub conectado e acme/legacy (sem CLAUDE.md) vinculado a Pagamentos. */
async function setup(): Promise<Setup> {
  const tenant = await seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos"],
    users: { admin: { roles: [{ roleKey: "tenant_admin" }] } },
  });
  const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, "github");
  const params = Object.fromEntries(started.url.searchParams);
  expect((await oauthCallback(t.baseUrl, "github", params, started.cookie)).status).toBe(302);
  const linked = await call(
    t.baseUrl,
    "POST",
    `/projects/${tenant.projects.Pagamentos}/repositories`,
    {
      token: tenant.users.admin!.token,
      body: { externalId: legacy.id },
    },
  );
  expect(linked.status).toBe(201);
  return {
    tenant,
    installationId: params.installation_id!,
    repositoryId: repositorySchema.parse(linked.body).id,
    projectId: tenant.projects.Pagamentos!,
  };
}

function pushPayload(s: Setup, overrides: Record<string, unknown> = {}) {
  return {
    ref: "refs/heads/main",
    before: legacy.head,
    after: FAKE_GITHUB_COMMITS.legacyValidClaudeMd,
    repository: { id: Number(legacy.id), full_name: "acme/legacy", default_branch: "main" },
    installation: { id: Number(s.installationId) },
    ...overrides,
  };
}

async function deliver(
  payload: unknown,
  options: { event?: string; deliveryId?: string; secret?: string } = {},
) {
  const body = JSON.stringify(payload);
  const signature = createHmac("sha256", options.secret ?? FAKE_WEBHOOK_SECRETS.github)
    .update(body)
    .digest("hex");
  const deliveryId = options.deliveryId ?? randomUUID();
  const response = await fetch(`${t.baseUrl}/webhooks/github`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": `sha256=${signature}`,
      "x-github-event": options.event ?? "push",
      "x-github-delivery": deliveryId,
    },
    body,
  });
  return { status: response.status, deliveryId };
}

const repoState = async (s: Setup) => {
  const res = await call(t.baseUrl, "GET", `/projects/${s.projectId}/repositories`, {
    token: s.tenant.users.admin!.token,
  });
  return repositoryListSchema.parse(res.body).data![0]!;
};

const delivery = (s: Setup, deliveryId: string) =>
  t.db.withTenant(s.tenant.id, (tx) =>
    webhookDeliveriesRepo.findDelivery(tx, "github", deliveryId),
  );

describe("POST /webhooks/github", () => {
  it("assinatura inválida → 401", async () => {
    const s = await setup();
    const res = await deliver(pushPayload(s), { secret: "outro-segredo" });
    expect(res.status).toBe(401);
    expect(await delivery(s, res.deliveryId)).toBeNull();
  });

  it("push válido no branch padrão → 202: revalida no commit after e grava a entrega", async () => {
    const s = await setup();
    expect((await repoState(s)).claudeMd.status).toBe("missing");
    const res = await deliver(pushPayload(s));
    expect(res.status).toBe(202);
    expect((await repoState(s)).claudeMd).toMatchObject({
      status: "valid",
      missingSections: [],
      commitSha: FAKE_GITHUB_COMMITS.legacyValidClaudeMd,
    });
    expect(await delivery(s, res.deliveryId)).toMatchObject({
      status: "processed",
      eventType: "push",
      error: null,
    });
    const events = await eventsOf(t.db, s.tenant.id, "repository.claude_md_checked");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorType: "webhook", actorId: "github" });
    expect(events[0]!.projectId).toBe(events[0]!.payload.projectId);
    expect(events[0]!.projectId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("push que muda o CLAUDE.md enfileira a checagem com as regras; a entrega repetida, não (feature 008)", async () => {
    const s = await setup();
    // Vínculo sem arquivo: nada na fila.
    expect(t.claudeMdQueue.forRepository(s.repositoryId)).toEqual([]);
    const first = await deliver(pushPayload(s));
    expect(first.status).toBe(202);
    expect(t.claudeMdQueue.forRepository(s.repositoryId)).toEqual([
      { tenantId: s.tenant.id, repositoryId: s.repositoryId },
    ]);
    expect((await deliver(pushPayload(s), { deliveryId: first.deliveryId })).status).toBe(200);
    expect(t.claudeMdQueue.forRepository(s.repositoryId)).toHaveLength(1);
  });

  it("CLAUDE.md que some e volta igual é comparado de novo com as regras (feature 008)", async () => {
    const s = await setup();
    const row = () =>
      t.db.withTenant(s.tenant.id, (tx) => repositoriesRepo.findRepository(tx, s.repositoryId));
    expect((await deliver(pushPayload(s))).status).toBe(202);
    const validated = (await row())!.claudeMdContentSha256!;
    // O worker comparou este conteúdo com as regras.
    await t.db.withTenant(s.tenant.id, (tx) =>
      repositoriesRepo.markClaudeMdConsistencyChecked(tx, s.repositoryId, validated),
    );
    // Push que apaga o arquivo: os achados são resolvidos e o conteúdo deixa de contar como comparado.
    expect((await deliver(pushPayload(s, { after: legacy.head }))).status).toBe(202);
    expect(await row()).toMatchObject({
      claudeMdStatus: "missing",
      claudeMdContentSha256: null,
      claudeMdConsistencySha256: null,
    });
    // O mesmo conteúdo volta: nova checagem na fila.
    expect((await deliver(pushPayload(s))).status).toBe(202);
    expect((await row())!.claudeMdContentSha256).toBe(validated);
    expect(t.claudeMdQueue.forRepository(s.repositoryId)).toHaveLength(2);
  });

  it("entrega repetida → 200 sem reprocessar", async () => {
    const s = await setup();
    const first = await deliver(pushPayload(s));
    expect(first.status).toBe(202);
    const again = await deliver(pushPayload(s), { deliveryId: first.deliveryId });
    expect(again.status).toBe(200);
    expect(await eventsOf(t.db, s.tenant.id, "repository.claude_md_checked")).toHaveLength(1);
  });

  it("atualiza branch padrão e nome vindos do push", async () => {
    const s = await setup();
    // Repositório renomeado no GitHub (o fake passa a conhecê-lo pelo nome novo).
    const state = t.integrations.state;
    const repos = state.repositories.get(s.installationId)!;
    const index = repos.findIndex((r) => r.id === legacy.id);
    repos[index] = { ...repos[index]!, fullName: "acme/legacy-app", defaultBranch: "trunk" };
    state.setFile(
      "acme/legacy-app",
      FAKE_GITHUB_COMMITS.legacyValidClaudeMd,
      "CLAUDE.md",
      state.files.get(`acme/legacy@${FAKE_GITHUB_COMMITS.legacyValidClaudeMd}:CLAUDE.md`)!.content,
    );
    const res = await deliver(
      pushPayload(s, {
        ref: "refs/heads/trunk",
        repository: {
          id: Number(legacy.id),
          full_name: "acme/legacy-app",
          default_branch: "trunk",
        },
      }),
    );
    expect(res.status).toBe(202);
    expect(await repoState(s)).toMatchObject({
      fullName: "acme/legacy-app",
      defaultBranch: "trunk",
    });
  });

  it.each([
    ["outro evento", (s: Setup) => ({ payload: pushPayload(s), event: "pull_request" })],
    [
      "instalação desconhecida",
      (s: Setup) => ({ payload: pushPayload(s, { installation: { id: 1 } }), event: "push" }),
    ],
    [
      "outro branch",
      (s: Setup) => ({ payload: pushPayload(s, { ref: "refs/heads/feat/x" }), event: "push" }),
    ],
    [
      "repositório não vinculado",
      (s: Setup) => ({
        payload: pushPayload(s, {
          repository: { id: 1003, full_name: "acme/web", default_branch: "main" },
        }),
        event: "push",
      }),
    ],
    [
      "branch apagado (after zerado)",
      (s: Setup) => ({ payload: pushPayload(s, { after: "0".repeat(40) }), event: "push" }),
    ],
  ])("%s → 200, nada é processado", async (name, build) => {
    const s = await setup();
    const { payload, event } = build(s);
    const res = await deliver(payload, { event });
    expect(res.status).toBe(200);
    // Feature 009: entrega não tratada de instalação conhecida fica gravada como `ignored`; sem
    // integração ativa não há tenant onde gravar.
    const row = await delivery(s, res.deliveryId);
    if (name === "instalação desconhecida") expect(row).toBeNull();
    else expect(row).toMatchObject({ status: "ignored", eventType: event });
    expect((await repoState(s)).claudeMd.status).toBe("missing");
    // A reentrega de uma entrega ignorada continua ignorada, sem linha nova.
    expect((await deliver(payload, { event, deliveryId: res.deliveryId })).status).toBe(200);
  });

  describe("ciclo de vida da instalação (feature 009)", () => {
    const integrationOf = async (s: Setup) => {
      const res = await call<{ data: Array<{ provider: string; status: string }> }>(
        t.baseUrl,
        "GET",
        "/integrations",
        { token: s.tenant.users.admin!.token },
      );
      return res.body.data.find((i) => i.provider === "github");
    };

    it("installation deleted → 202: integração desconectada, evento de ator webhook", async () => {
      const s = await setup();
      const payload = { action: "deleted", installation: { id: Number(s.installationId) } };
      const res = await deliver(payload, { event: "installation" });
      expect(res.status).toBe(202);
      expect(await delivery(s, res.deliveryId)).toMatchObject({
        status: "processed",
        eventType: "installation",
      });
      expect((await integrationOf(s))?.status).toBe("disconnected");
      const events = await eventsOf(t.db, s.tenant.id, "integration.disconnected");
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        actorType: "webhook",
        actorId: "github",
        payload: { provider: "github", reason: "installation_deleted" },
      });
      // Depois de desconectada, a instalação não roteia mais para o tenant: nada é gravado.
      const again = await deliver(payload, { event: "installation" });
      expect(again.status).toBe(200);
      expect(await delivery(s, again.deliveryId)).toBeNull();
      expect(await eventsOf(t.db, s.tenant.id, "integration.disconnected")).toHaveLength(1);
    });

    it.each([
      ["installation", { action: "suspend" }],
      ["installation", { action: "new_permissions_accepted" }],
      ["installation_repositories", { action: "removed" }],
      ["installation_repositories", { action: "deleted" }],
    ])("%s %o → 200, gravada como ignored, integração intacta", async (event, extra) => {
      const s = await setup();
      const res = await deliver(
        { ...extra, installation: { id: Number(s.installationId) } },
        { event },
      );
      expect(res.status).toBe(200);
      expect(await delivery(s, res.deliveryId)).toMatchObject({ status: "ignored" });
      expect((await integrationOf(s))?.status).toBe("connected");
      expect(await eventsOf(t.db, s.tenant.id, "integration.disconnected")).toEqual([]);
    });

    it("installation deleted com assinatura errada → 401, integração intacta", async () => {
      const s = await setup();
      const res = await deliver(
        { action: "deleted", installation: { id: Number(s.installationId) } },
        { event: "installation", secret: "errado" },
      );
      expect(res.status).toBe(401);
      expect((await integrationOf(s))?.status).toBe("connected");
    });
  });

  it("GitHub fora → entrega failed, status igual", async () => {
    const s = await setup();
    const original = t.integrations.git.create;
    const spy = vi.spyOn(t.integrations.git, "create").mockImplementation((connection) => {
      const git: GitProvider = original(connection);
      return {
        ...git,
        getFile: async () => {
          throw new IntegrationError("unavailable", "fora do ar");
        },
      };
    });
    try {
      const res = await deliver(pushPayload(s));
      expect(res.status).toBe(202);
      expect(await delivery(s, res.deliveryId)).toMatchObject({
        status: "failed",
        error: "unavailable",
      });
    } finally {
      spy.mockRestore();
    }
    expect((await repoState(s)).claudeMd.status).toBe("missing");
  });

  it("reentrega de entrega que falhou → 202: processa de novo e conserta o selo", async () => {
    const s = await setup();
    const spy = vi.spyOn(t.integrations.git, "create").mockImplementation(() => {
      throw new IntegrationError("unavailable", "fora do ar");
    });
    let first: Awaited<ReturnType<typeof deliver>>;
    try {
      first = await deliver(pushPayload(s));
      expect(first.status).toBe(202);
    } finally {
      spy.mockRestore();
    }
    expect(await delivery(s, first.deliveryId)).toMatchObject({ status: "failed" });

    // "Redeliver" no GitHub: mesmo X-GitHub-Delivery.
    const again = await deliver(pushPayload(s), { deliveryId: first.deliveryId });
    expect(again.status).toBe(202);
    expect(await delivery(s, first.deliveryId)).toMatchObject({ status: "processed", error: null });
    expect((await repoState(s)).claudeMd.status).toBe("valid");

    // Já processada: a próxima reentrega é ignorada.
    expect((await deliver(pushPayload(s), { deliveryId: first.deliveryId })).status).toBe(200);
    expect(await eventsOf(t.db, s.tenant.id, "repository.claude_md_checked")).toHaveLength(1);
  });
});
