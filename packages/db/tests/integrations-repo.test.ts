// Repositórios da feature 002 (integrações, chave de dados, mapeamento de status) contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDbClient,
  identityRepo,
  integrationsRepo,
  projectsRepo,
  statusMappingsRepo,
  type DbClient,
} from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;

type Tenant = { tenantId: string; userId: string };

async function createTenant(): Promise<Tenant> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const slug = `t-${tenantId.slice(0, 8)}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${tenantId}, ${`Tenant ${slug}`}, ${slug}, ${`org_${tenantId}`})`),
  );
  await client.withTenant(tenantId, (tx) =>
    identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${tenantId}`,
      email: `admin-${tenantId.slice(0, 8)}@exemplo.com`,
      name: "Admin",
    }),
  );
  return { tenantId, userId };
}

const jira = (t: Tenant, overrides: Partial<integrationsRepo.IntegrationConnectValues> = {}) => ({
  id: randomUUID(),
  tenantId: t.tenantId,
  kind: "issue_tracker" as const,
  provider: "jira" as const,
  status: "connected" as const,
  externalAccount: "https://acme.atlassian.net",
  externalAccountId: randomUUID(),
  grantedScopes: ["read:jira-work"],
  encryptedCredentials: Buffer.from("cifrado"),
  connectedBy: t.userId,
  ...overrides,
});

beforeAll(() => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 3 });
});

afterAll(async () => {
  await client.close();
});

describe("integrationsRepo", () => {
  it("reconectar reaproveita a linha do tipo e zera webhook e teste", async () => {
    const t = await createTenant();
    const first = await client.withTenant(t.tenantId, async (tx) => {
      const row = await integrationsRepo.upsertConnectedIntegration(tx, jira(t));
      await integrationsRepo.updateIntegration(tx, row.id, {
        status: "error",
        webhookExternalIds: ["1"],
        webhookJql: "project IN (PAG)",
        lastTestError: "falhou",
      });
      return row;
    });
    const again = await client.withTenant(t.tenantId, (tx) =>
      integrationsRepo.upsertConnectedIntegration(
        tx,
        jira(t, { externalAccount: "https://outro.atlassian.net" }),
      ),
    );
    expect(again.id).toBe(first.id);
    expect(again).toMatchObject({
      status: "connected",
      externalAccount: "https://outro.atlassian.net",
      webhookExternalIds: [],
      webhookJql: null,
      lastTestError: null,
    });
  });

  it("chaves dos projetos mapeados: só ativos e com chave, na ordem de criação", async () => {
    const t = await createTenant();
    await client.withTenant(t.tenantId, async (tx) => {
      await projectsRepo.insertProject(tx, {
        id: randomUUID(),
        tenantId: t.tenantId,
        name: "Sem chave",
      });
      await tx.execute(rawSql`
        insert into projects (id, tenant_id, name, issue_tracker_project_key, archived_at, created_at) values
          (${randomUUID()}, ${t.tenantId}, 'Pagamentos', 'PAG', null, now() - interval '2 minutes'),
          (${randomUUID()}, ${t.tenantId}, 'CRM', 'CRM', null, now() - interval '1 minute'),
          (${randomUUID()}, ${t.tenantId}, 'Antigo', 'OLD', now(), now() - interval '3 minutes')`);
    });
    const keys = await client.withTenant(t.tenantId, (tx) =>
      integrationsRepo.listMappedIssueTrackerProjectKeys(tx),
    );
    expect(keys).toEqual(["PAG", "CRM"]);
  });

  it("chave de dados: gravações simultâneas ficam com uma só", async () => {
    const t = await createTenant();
    const write = (key: string) =>
      client.withTenant(t.tenantId, (tx) =>
        integrationsRepo.insertTenantDataKeyIfAbsent(tx, {
          tenantId: t.tenantId,
          encryptedDataKey: Buffer.from(key),
          masterKeyRef: "local",
        }),
      );
    const [a, b] = await Promise.all([write("a"), write("b")]);
    expect(a.encryptedDataKey.equals(b.encryptedDataKey)).toBe(true);
    const stored = await client.withTenant(t.tenantId, (tx) =>
      integrationsRepo.findTenantDataKey(tx),
    );
    expect(stored?.encryptedDataKey.equals(a.encryptedDataKey)).toBe(true);
  });

  it("renovação de webhooks: acha, entre tenants, só os do Jira a vencer e não desconectados", async () => {
    const soon = new Date(Date.now() + 2 * 86_400_000);
    const later = new Date(Date.now() + 20 * 86_400_000);
    const [a, b, c] = [await createTenant(), await createTenant(), await createTenant()];
    const ids: Record<string, string> = {};
    for (const [t, expiresAt, status] of [
      [a, soon, "connected"],
      [b, later, "connected"],
      [c, soon, "disconnected"],
    ] as const) {
      ids[t.tenantId] = await client.withTenant(t.tenantId, async (tx) => {
        const row = await integrationsRepo.upsertConnectedIntegration(tx, jira(t));
        await integrationsRepo.updateIntegration(tx, row.id, {
          webhookExpiresAt: expiresAt,
          status,
        });
        return row.id;
      });
    }
    const due = await client.listJiraWebhooksDueForRefresh(new Date(Date.now() + 7 * 86_400_000));
    expect(due).toContainEqual({ tenantId: a.tenantId, integrationId: ids[a.tenantId] });
    expect(due.map((d) => d.tenantId)).not.toContain(b.tenantId);
    expect(due.map((d) => d.tenantId)).not.toContain(c.tenantId);
  });
});

describe("statusMappingsRepo", () => {
  it("mapeamento padrão: 12 estados com ip:<estado>, idempotente", async () => {
    const t = await createTenant();
    await client.withTenant(t.tenantId, async (tx) => {
      await statusMappingsRepo.seedDefaultStatusMappings(tx, t.tenantId, randomUUID);
      await statusMappingsRepo.seedDefaultStatusMappings(tx, t.tenantId, randomUUID);
    });
    const rows = await client.withTenant(t.tenantId, (tx) =>
      statusMappingsRepo.listStatusMappings(tx, null),
    );
    expect(rows).toHaveLength(12);
    expect(rows.find((r) => r.state === "spec_review")).toMatchObject({
      labels: ["ip:spec_review"],
      externalStatus: null,
      projectId: null,
    });
  });

  it("substituir o escopo do projeto não mexe no padrão do tenant", async () => {
    const t = await createTenant();
    const projectId = randomUUID();
    await client.withTenant(t.tenantId, async (tx) => {
      await projectsRepo.insertProject(tx, {
        id: projectId,
        tenantId: t.tenantId,
        name: "Pagamentos",
      });
      await statusMappingsRepo.seedDefaultStatusMappings(tx, t.tenantId, randomUUID);
      await statusMappingsRepo.replaceStatusMappings(tx, { tenantId: t.tenantId, projectId }, [
        {
          id: randomUUID(),
          state: "spec_review",
          externalStatus: "10002",
          externalStatusName: "Revisão técnica",
          labels: [],
        },
      ]);
      await statusMappingsRepo.replaceStatusMappings(tx, { tenantId: t.tenantId, projectId }, [
        {
          id: randomUUID(),
          state: "ready",
          externalStatus: null,
          externalStatusName: null,
          labels: ["pronta"],
        },
      ]);
    });
    const rows = await client.withTenant(t.tenantId, (tx) =>
      statusMappingsRepo.listStatusMappings(tx, projectId),
    );
    expect(rows.filter((r) => r.projectId === projectId).map((r) => r.state)).toEqual(["ready"]);
    expect(rows.filter((r) => r.projectId === null)).toHaveLength(12);
    expect(
      await client.withTenant(t.tenantId, (tx) => statusMappingsRepo.projectExists(tx, projectId)),
    ).toBe(true);
    expect(
      await client.withTenant(t.tenantId, (tx) =>
        statusMappingsRepo.projectExists(tx, randomUUID()),
      ),
    ).toBe(false);
  });

  it("todas as linhas do tenant: padrão e projetos, sem as de outro tenant (troca de site do Jira)", async () => {
    const t = await createTenant();
    const other = await createTenant();
    const [p1, p2] = [randomUUID(), randomUUID()];
    await client.withTenant(t.tenantId, async (tx) => {
      for (const id of [p1, p2])
        await projectsRepo.insertProject(tx, {
          id,
          tenantId: t.tenantId,
          name: `P ${id.slice(0, 4)}`,
        });
      await statusMappingsRepo.seedDefaultStatusMappings(tx, t.tenantId, randomUUID);
      for (const projectId of [p1, p2])
        await statusMappingsRepo.replaceStatusMappings(tx, { tenantId: t.tenantId, projectId }, [
          {
            id: randomUUID(),
            state: "spec_review",
            externalStatus: "10002",
            externalStatusName: "Revisão técnica",
            labels: [],
          },
        ]);
    });
    await client.withTenant(other.tenantId, (tx) =>
      statusMappingsRepo.seedDefaultStatusMappings(tx, other.tenantId, randomUUID),
    );

    const rows = await client.withTenant(t.tenantId, (tx) =>
      statusMappingsRepo.listAllStatusMappings(tx),
    );

    expect(rows).toHaveLength(14);
    expect(rows.every((r) => r.tenantId === t.tenantId)).toBe(true);
    expect(rows.filter((r) => r.projectId === null)).toHaveLength(12);
    expect(new Set(rows.flatMap((r) => (r.projectId ? [r.projectId] : [])))).toEqual(
      new Set([p1, p2]),
    );
  });
});
