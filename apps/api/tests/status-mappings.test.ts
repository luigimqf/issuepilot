// T20: status do Jira e mapeamento de status (RF-006).
import { INTEGRATION_MESSAGES, statusMappingListSchema } from "@issue-pilot/contracts";
import { ISSUE_STATES } from "@issue-pilot/domain";
import { projectsRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

const newTenant = () =>
  seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      po: { roles: [{ roleKey: "po" }] },
      dev: { roles: [{ roleKey: "developer" }] },
    },
  });

async function connectJira(tenant: SeededTenant, code = "fake-ok") {
  const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, "jira");
  await oauthCallback(t.baseUrl, "jira", { code, state: started.state }, started.cookie);
}

const getMappings = async (
  tenant: SeededTenant,
  projectId?: string,
  token = tenant.users.admin!.token,
) => {
  const res = await call(
    t.baseUrl,
    "GET",
    `/status-mappings${projectId ? `?projectId=${projectId}` : ""}`,
    { token },
  );
  return {
    status: res.status,
    data: statusMappingListSchema.parse(res.body ?? {}).data ?? [],
    body: res.body,
  };
};

const put = (tenant: SeededTenant, body: unknown, token = tenant.users.admin!.token) =>
  call(t.baseUrl, "PUT", "/status-mappings", { token, body });

/** Os 12 estados com as labels padrão, trocando os informados. */
const fullMapping = (
  overrides: Record<string, { externalStatus?: string | null; labels?: string[] }>,
) =>
  ISSUE_STATES.map((state) => ({
    state,
    externalStatus: overrides[state]?.externalStatus ?? null,
    labels: overrides[state]?.labels ?? [`ip:${state}`],
  }));

describe("Status do issue tracker", () => {
  it("lista os status do site e de um projeto (id e nome)", async () => {
    const tenant = await newTenant();
    await connectJira(tenant);
    const site = await call<{ data: Array<{ id: string; name: string }> }>(
      t.baseUrl,
      "GET",
      "/integrations/issue-tracker/statuses",
      { token: tenant.users.admin!.token },
    );
    expect(site.status).toBe(200);
    expect(site.body.data).toContainEqual({ id: "10001", name: "Em análise" });
    expect(Object.keys(site.body.data[0]!)).toEqual(["id", "name"]);
    const project = await call(
      t.baseUrl,
      "GET",
      "/integrations/issue-tracker/statuses?projectKey=PAG",
      {
        token: tenant.users.po!.token,
      },
    );
    expect(project.status).toBe(200);
  });

  it("status que pertence a um só projeto do Jira vem com projectKey e projectName", async () => {
    const tenant = await newTenant();
    await connectJira(tenant);
    const site = t.integrations.state.siteStatuses;
    const scoped = [
      {
        id: "19004",
        name: "Concluído",
        category: "done" as const,
        project: { key: "SAM1", name: "Billing" },
      },
      {
        id: "19005",
        name: "Concluído",
        category: "done" as const,
        project: { key: "KAN", name: "IssuePilot" },
      },
    ];
    site.push(...scoped);
    try {
      const res = await call<{ data: Array<Record<string, string>> }>(
        t.baseUrl,
        "GET",
        "/integrations/issue-tracker/statuses",
        { token: tenant.users.admin!.token },
      );
      expect(res.status).toBe(200);
      expect(res.body.data).toContainEqual({
        id: "19004",
        name: "Concluído",
        projectKey: "SAM1",
        projectName: "Billing",
      });
      expect(res.body.data).toContainEqual({
        id: "19005",
        name: "Concluído",
        projectKey: "KAN",
        projectName: "IssuePilot",
      });
      // Status do site continua só com id e nome.
      expect(res.body.data).toContainEqual({ id: "10001", name: "Em análise" });
    } finally {
      site.splice(site.length - scoped.length, scoped.length);
    }
  });

  it("sem Jira conectado ou com token revogado → 424; developer → 403", async () => {
    const tenant = await newTenant();
    const path = "/integrations/issue-tracker/statuses";
    expect((await call(t.baseUrl, "GET", path, { token: tenant.users.admin!.token })).status).toBe(
      424,
    );
    await connectJira(tenant, "fake-revoked");
    const res = await call(t.baseUrl, "GET", path, { token: tenant.users.admin!.token });
    expect(res.status).toBe(424);
    expect(res.body).toMatchObject({ code: "INTEGRATION_UNAVAILABLE" });
    expect((await call(t.baseUrl, "GET", path, { token: tenant.users.dev!.token })).status).toBe(
      403,
    );
  });
});

describe("Mensagens do 424 dos status (segunda revisão, R5)", () => {
  const RECONNECT = "Não foi possível acessar o Jira. Reconecte a integração.";
  const UNRESPONSIVE = "O Jira não respondeu. Tente de novo em alguns minutos.";

  it.each([
    ["fake-revoked", RECONNECT],
    ["fake-unavailable", UNRESPONSIVE],
  ])("%s → 424 com a mensagem da spec no GET e no PUT", async (code, message) => {
    const tenant = await newTenant();
    await connectJira(tenant, code);
    const statuses = await call(t.baseUrl, "GET", "/integrations/issue-tracker/statuses", {
      token: tenant.users.admin!.token,
    });
    expect(statuses.status).toBe(424);
    expect(statuses.body).toMatchObject({ code: "INTEGRATION_UNAVAILABLE", message });
    const saved = await put(tenant, {
      mappings: fullMapping({ ready: { externalStatus: "10001" } }),
    });
    expect(saved.status).toBe(424);
    expect(saved.body).toMatchObject({ code: "INTEGRATION_UNAVAILABLE", message });
  });

  it("sem Jira conectado → 424 com a mensagem da spec", async () => {
    const tenant = await newTenant();
    const statuses = await call(t.baseUrl, "GET", "/integrations/issue-tracker/statuses", {
      token: tenant.users.admin!.token,
    });
    expect(statuses.body).toMatchObject({ message: INTEGRATION_MESSAGES.jiraNotConnected });
  });
});

describe("Mapeamento de status", () => {
  it("tenant novo tem o padrão só com labels ip:<estado>, na ordem da pipeline", async () => {
    const tenant = await newTenant();
    const { data } = await getMappings(tenant, undefined, tenant.users.dev!.token);
    expect(data.map((m) => m.state)).toEqual([...ISSUE_STATES]);
    expect(data[0]).toEqual({
      state: "needs_info",
      externalStatus: null,
      externalStatusName: null,
      labels: ["ip:needs_info"],
      source: "tenant",
    });
  });

  it("mapear estado para status e label: salva o nome do status e o GET devolve", async () => {
    const tenant = await newTenant();
    await connectJira(tenant);
    const res = await put(tenant, {
      mappings: fullMapping({
        spec_review: { externalStatus: "10001", labels: ["ip:spec-review"] },
      }),
    });
    expect(res.status).toBe(200);
    const { data } = await getMappings(tenant);
    expect(data.find((m) => m.state === "spec_review")).toEqual({
      state: "spec_review",
      externalStatus: "10001",
      externalStatusName: "Em análise",
      labels: ["ip:spec-review"],
      source: "tenant",
    });
    const [event] = await eventsOf(t.db, tenant.id, "status_mapping.updated");
    expect(event).toMatchObject({
      actorId: tenant.users.admin!.id,
      projectId: null,
      payload: { scope: "tenant" },
    });
  });

  it("estado sem status e sem label → 400 com a mensagem da spec", async () => {
    const tenant = await newTenant();
    const res = await put(tenant, { mappings: fullMapping({ quality_check: { labels: [] } }) });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Escolha um status ou informe ao menos uma label.",
    });
  });

  it("labels são aparadas e sem repetição; label com espaço é recusada", async () => {
    const tenant = await newTenant();
    expect(
      (
        await put(tenant, {
          mappings: fullMapping({ ready: { labels: [" ip:ready ", "ip:ready", "pronta"] } }),
        })
      ).status,
    ).toBe(200);
    expect((await getMappings(tenant)).data.find((m) => m.state === "ready")!.labels).toEqual([
      "ip:ready",
      "pronta",
    ]);
    const bad = await put(tenant, { mappings: fullMapping({ ready: { labels: ["em analise"] } }) });
    expect(bad.status).toBe(400);
  });

  it("status que não existe no Jira → 400; status sem Jira conectado → 424", async () => {
    const tenant = await newTenant();
    const noJira = await put(tenant, {
      mappings: fullMapping({ ready: { externalStatus: "10001" } }),
    });
    expect(noJira.status).toBe(424);
    await connectJira(tenant);
    const unknown = await put(tenant, {
      mappings: fullMapping({ ready: { externalStatus: "99999" } }),
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({ message: "Status não encontrado no Jira." });
  });

  describe("Jira fora depois de salvar um status (segunda revisão, B2)", () => {
    const disconnectJira = async (tenant: SeededTenant) => {
      const list = await call<{ data: Array<{ id: string; provider: string }> }>(
        t.baseUrl,
        "GET",
        "/integrations",
        { token: tenant.users.admin!.token },
      );
      const jira = list.body.data.find((i) => i.provider === "jira")!;
      const res = await call(t.baseUrl, "DELETE", `/integrations/${jira.id}`, {
        token: tenant.users.admin!.token,
      });
      expect(res.status).toBe(204);
    };

    it.each([
      ["desconectado", disconnectJira],
      ["com o token revogado", (tenant: SeededTenant) => connectJira(tenant, "fake-revoked")],
    ])(
      "Jira %s: mudar só uma label → 200 e o nome gravado fica; status novo → 424",
      async (_, breakJira) => {
        const tenant = await newTenant();
        await connectJira(tenant);
        const saved = await put(tenant, {
          mappings: fullMapping({ spec_review: { externalStatus: "10001" } }),
        });
        expect(saved.status).toBe(200);
        await breakJira(tenant);

        const labelOnly = await put(tenant, {
          mappings: fullMapping({
            spec_review: { externalStatus: "10001" },
            ready: { labels: ["ip:ready", "pronta"] },
          }),
        });
        expect(labelOnly.status).toBe(200);
        const { data } = await getMappings(tenant);
        expect(data.find((m) => m.state === "spec_review")).toMatchObject({
          externalStatus: "10001",
          externalStatusName: "Em análise",
        });
        expect(data.find((m) => m.state === "ready")!.labels).toEqual(["ip:ready", "pronta"]);

        const changed = await put(tenant, {
          mappings: fullMapping({ spec_review: { externalStatus: "10002" } }),
        });
        expect(changed.status).toBe(424);
        const moved = await put(tenant, {
          mappings: fullMapping({ ready: { externalStatus: "10001" } }),
        });
        expect(moved.status).toBe(424);
        // Nada mudou com os 424.
        expect((await getMappings(tenant)).data.find((m) => m.state === "ready")!.labels).toEqual([
          "ip:ready",
          "pronta",
        ]);
      },
    );

    it("o status salvo vale por escopo: o do padrão não libera o mesmo status no projeto", async () => {
      const tenant = await newTenant();
      await connectJira(tenant);
      const projectId = tenant.projects.Pagamentos!;
      await put(tenant, { mappings: fullMapping({ spec_review: { externalStatus: "10001" } }) });
      expect(
        (
          await put(tenant, {
            projectId,
            mappings: [{ state: "ready", externalStatus: "10002", labels: [] }],
          })
        ).status,
      ).toBe(200);
      await disconnectJira(tenant);

      const sameInProject = await put(tenant, {
        projectId,
        mappings: [{ state: "ready", externalStatus: "10002", labels: ["pronta"] }],
      });
      expect(sameInProject.status).toBe(200);
      const fromTenant = await put(tenant, {
        projectId,
        mappings: [
          { state: "ready", externalStatus: "10002", labels: [] },
          { state: "spec_review", externalStatus: "10001", labels: [] },
        ],
      });
      expect(fromTenant.status).toBe(424);
    });
  });

  it("mapeamento por projeto sobrepõe o do tenant só nos estados que define", async () => {
    const tenant = await newTenant();
    await connectJira(tenant);
    const projectId = tenant.projects.Pagamentos!;
    await put(tenant, { mappings: fullMapping({ spec_review: { externalStatus: "10001" } }) });
    const res = await put(tenant, {
      projectId,
      mappings: [{ state: "spec_review", externalStatus: "10002", labels: [] }],
    });
    expect(res.status).toBe(200);

    const { data } = await getMappings(tenant, projectId);
    expect(data.find((m) => m.state === "spec_review")).toMatchObject({
      externalStatusName: "Revisão técnica",
      source: "project",
    });
    expect(data.find((m) => m.state === "ready")).toMatchObject({
      labels: ["ip:ready"],
      source: "tenant",
    });
    // O padrão do tenant não mudou.
    expect((await getMappings(tenant)).data.find((m) => m.state === "spec_review")).toMatchObject({
      externalStatusName: "Em análise",
      source: "tenant",
    });
    const events = await eventsOf(t.db, tenant.id, "status_mapping.updated");
    expect(events.at(-1)).toMatchObject({
      projectId,
      payload: { scope: "project", states: ["spec_review"] },
    });
  });

  it("projeto com chave do Jira usa os status do projeto", async () => {
    const tenant = await newTenant();
    await connectJira(tenant);
    const projectId = uuidv7();
    await t.db.withTenant(tenant.id, (tx) =>
      projectsRepo.insertProject(tx, {
        id: projectId,
        tenantId: tenant.id,
        name: "CRM",
        issueTrackerProjectKey: "CRM",
      }),
    );
    t.integrations.state.projectStatuses.set("CRM", [
      { id: "20000", name: "Triagem", category: "todo" },
    ]);
    const res = await put(tenant, {
      projectId,
      mappings: [{ state: "ready", externalStatus: "20000", labels: [] }],
    });
    expect(res.status).toBe(200);
    expect(
      (await getMappings(tenant, projectId)).data.find((m) => m.state === "ready"),
    ).toMatchObject({
      externalStatusName: "Triagem",
    });
  });

  it("projeto de outro tenant ou inexistente → 404; PO pode salvar; developer não", async () => {
    const [a, b] = await Promise.all([newTenant(), newTenant()]);
    const foreign = b.projects.Pagamentos!;
    expect((await getMappings(a, foreign)).status).toBe(404);
    expect(
      (await put(a, { projectId: foreign, mappings: [{ state: "ready", labels: ["x"] }] })).status,
    ).toBe(404);
    expect((await getMappings(a, uuidv7())).status).toBe(404);
    expect((await put(a, { mappings: fullMapping({}) }, a.users.po!.token)).status).toBe(200);
    expect((await put(a, { mappings: fullMapping({}) }, a.users.dev!.token)).status).toBe(403);
  });

  it("padrão do tenant sem os 12 estados → 400 e nada muda", async () => {
    const tenant = await newTenant();
    const before = (await getMappings(tenant)).data;
    expect(before).toHaveLength(12);
    for (const mappings of [[], [{ state: "spec_review", labels: ["ip:spec-review"] }]]) {
      const res = await put(tenant, { mappings });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: "VALIDATION_ERROR",
        message: "O mapeamento padrão precisa ter os 12 estados.",
      });
    }
    expect((await getMappings(tenant)).data).toEqual(before);
    expect(await eventsOf(t.db, tenant.id, "status_mapping.updated")).toHaveLength(0);
  });

  it("projeto pode zerar as sobreposições e volta a herdar o padrão", async () => {
    const tenant = await newTenant();
    const projectId = tenant.projects.Pagamentos!;
    expect(
      (await put(tenant, { projectId, mappings: [{ state: "ready", labels: ["pronta"] }] })).status,
    ).toBe(200);
    expect((await put(tenant, { projectId, mappings: [] })).status).toBe(200);
    const effective = (await getMappings(tenant, projectId)).data;
    expect(effective).toHaveLength(12);
    expect(effective.every((m) => m.source === "tenant")).toBe(true);
  });

  it("mais de 20 labels num estado → 400 com a mensagem da spec", async () => {
    const tenant = await newTenant();
    const labels = Array.from({ length: 21 }, (_, i) => `l${i}`);
    const res = await put(tenant, { mappings: fullMapping({ ready: { labels } }) });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ message: "No máximo 20 labels por estado." });
  });

  it("estado repetido → 400", async () => {
    const tenant = await newTenant();
    const res = await put(tenant, {
      mappings: [
        { state: "ready", labels: ["a"] },
        { state: "ready", labels: ["b"] },
      ],
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ message: "Estado repetido." });
  });
});
