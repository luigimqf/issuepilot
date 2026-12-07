// Repositórios da feature 003 (projetos, repositórios, entregas de webhook) contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDbClient,
  identityRepo,
  integrationsRepo,
  projectsRepo,
  repositoriesRepo,
  webhookDeliveriesRepo,
  type DbClient,
} from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;

/** Espera até alguma conexão estar parada numa trava executando um comando que casa com `queryLike`. */
async function waitForLockWait(queryLike: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    // Pelo papel da aplicação (o mesmo das conexões observadas): só assim o `pg_stat_activity` mostra o comando.
    const rows = await client.withTenant(randomUUID(), (tx) =>
      tx.execute(rawSql`
        select 1 from pg_stat_activity
        where datname = current_database() and state = 'active' and wait_event_type = 'Lock'
          and query ilike ${queryLike}`),
    );
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Nenhuma conexão esperando trava em "${queryLike}" depois de 10 s.`);
}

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

async function project(t: Tenant, name: string, extra: { key?: string; createdAt?: Date } = {}) {
  const id = randomUUID();
  await client.withTenant(t.tenantId, (tx) =>
    projectsRepo.insertProject(tx, {
      id,
      tenantId: t.tenantId,
      name,
      issueTrackerProjectKey: extra.key ?? null,
      createdAt: extra.createdAt,
    }),
  );
  return id;
}

async function repository(
  t: Tenant,
  projectId: string,
  fullName: string,
  externalId: string = randomUUID(),
) {
  const id = randomUUID();
  await client.withTenant(t.tenantId, (tx) =>
    repositoriesRepo.insertRepository(tx, {
      id,
      tenantId: t.tenantId,
      projectId,
      provider: "github",
      externalId,
      fullName,
      defaultBranch: "main",
    }),
  );
  return id;
}

beforeAll(() => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
});

afterAll(async () => {
  await client.close();
});

describe("projectsRepo", () => {
  it("lista com repositórios, em ordem de nome, sem arquivados por padrão", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const crm = await project(t, "CRM");
    const old = await project(t, "Legado");
    await client.withTenant(t.tenantId, (tx) =>
      projectsRepo.updateProject(tx, old, { archivedAt: new Date() }),
    );
    await repository(t, pag, "acme/payments");

    const page = await client.withTenant(t.tenantId, (tx) =>
      projectsRepo.listProjects(tx, {
        projectIds: null,
        includeArchived: false,
        page: 1,
        pageSize: 20,
      }),
    );
    expect(page.total).toBe(2);
    expect(page.rows.map((p) => p.id)).toEqual([crm, pag]);
    expect(page.rows[1]!.repositories.map((r) => r.fullName)).toEqual(["acme/payments"]);
    expect(page.rows[0]!.repositories).toEqual([]);

    const all = await client.withTenant(t.tenantId, (tx) =>
      projectsRepo.listProjects(tx, {
        projectIds: null,
        includeArchived: true,
        page: 1,
        pageSize: 20,
      }),
    );
    expect(all.rows.map((p) => p.id)).toEqual([crm, old, pag]);
    expect(all.rows[1]!.archivedAt).not.toBeNull();
  });

  it("filtra pelos ids visíveis e pagina", async () => {
    const t = await createTenant();
    const ids: string[] = [];
    for (const name of ["A1", "A2", "A3"]) ids.push(await project(t, name));
    const visible = await client.withTenant(t.tenantId, (tx) =>
      projectsRepo.listProjects(tx, {
        projectIds: [ids[0]!, ids[2]!],
        includeArchived: false,
        page: 2,
        pageSize: 1,
      }),
    );
    expect(visible.total).toBe(2);
    expect(visible.rows.map((p) => p.id)).toEqual([ids[2]]);
    const none = await client.withTenant(t.tenantId, (tx) =>
      projectsRepo.listProjects(tx, {
        projectIds: [],
        includeArchived: true,
        page: 1,
        pageSize: 20,
      }),
    );
    expect(none).toEqual({ rows: [], total: 0 });
  });

  it("acha por id (com repositórios), por nome e por chave, inclusive arquivados", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos", { key: "PAG" });
    await repository(t, pag, "acme/payments");
    await client.withTenant(t.tenantId, (tx) =>
      projectsRepo.updateProject(tx, pag, { archivedAt: new Date() }),
    );
    const found = await client.withTenant(t.tenantId, async (tx) => ({
      byId: await projectsRepo.findProject(tx, pag),
      byName: await projectsRepo.findProjectByName(tx, "Pagamentos"),
      byKey: await projectsRepo.findProjectByKey(tx, "PAG"),
      missing: await projectsRepo.findProject(tx, randomUUID()),
    }));
    expect(found.byId?.repositories.map((r) => r.fullName)).toEqual(["acme/payments"]);
    expect(found.byName?.id).toBe(pag);
    expect(found.byKey?.id).toBe(pag);
    expect(found.missing).toBeNull();
  });

  it("atualiza nome, chave e arquivamento e devolve a linha; id de outro tenant não muda nada", async () => {
    const t = await createTenant();
    const other = await createTenant();
    const pag = await project(t, "Pagamentos", { key: "PAG" });
    const updated = await client.withTenant(t.tenantId, (tx) =>
      projectsRepo.updateProject(tx, pag, { name: "Pagamentos BR", issueTrackerProjectKey: null }),
    );
    expect(updated).toMatchObject({
      name: "Pagamentos BR",
      issueTrackerProjectKey: null,
      archivedAt: null,
    });
    const cross = await client.withTenant(other.tenantId, (tx) =>
      projectsRepo.updateProject(tx, pag, { name: "Invasor" }),
    );
    expect(cross).toBeNull();
  });
});

describe("repositoriesRepo", () => {
  it("acha pelo id externo com o nome do projeto e lista os vinculados por id externo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repoId = await repository(t, pag, "acme/payments", "1001");
    const result = await client.withTenant(t.tenantId, async (tx) => ({
      byExternal: await repositoriesRepo.findByExternalId(tx, "github", "1001"),
      missing: await repositoriesRepo.findByExternalId(tx, "github", "999"),
      linked: await repositoriesRepo.listLinkedProjects(tx, "github"),
      byId: await repositoriesRepo.findRepository(tx, repoId),
    }));
    expect(result.byExternal).toMatchObject({
      id: repoId,
      projectId: pag,
      projectName: "Pagamentos",
    });
    expect(result.missing).toBeNull();
    expect(result.linked.get("1001")).toBe(pag);
    expect(result.byId).toMatchObject({ fullName: "acme/payments", claudeMdStatus: "unknown" });
  });

  it("grava a checagem do CLAUDE.md, com branch e nome atualizáveis", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repoId = await repository(t, pag, "acme/legacy");
    const checkedAt = new Date("2026-12-05T12:00:00Z");
    const saved = await client.withTenant(t.tenantId, (tx) =>
      repositoriesRepo.saveClaudeMdCheck(tx, repoId, {
        status: "invalid",
        missingSections: ["Exemplos de referência"],
        commitSha: "abc123",
        checkedAt,
        defaultBranch: "trunk",
        fullName: "acme/legacy-app",
      }),
    );
    expect(saved).toMatchObject({
      claudeMdStatus: "invalid",
      claudeMdMissingSections: ["Exemplos de referência"],
      claudeMdCommitSha: "abc123",
      claudeMdCheckedAt: checkedAt,
      defaultBranch: "trunk",
      fullName: "acme/legacy-app",
    });
  });

  it("apaga e diz se apagou", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repoId = await repository(t, pag, "acme/web");
    const result = await client.withTenant(t.tenantId, async (tx) => [
      await repositoriesRepo.deleteRepository(tx, repoId),
      await repositoriesRepo.deleteRepository(tx, repoId),
    ]);
    expect(result).toEqual([true, false]);
  });

  it("findRepository com trava: share espera o desvínculo (update) e não acha o repositório apagado", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repoId = await repository(t, pag, "acme/web");
    let release!: () => void;
    const mayCommit = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));

    // "Desvínculo": trava a linha, apaga e só faz commit quando liberado.
    const unlink = client.withTenant(t.tenantId, async (tx) => {
      expect(await repositoriesRepo.findRepository(tx, repoId, { lock: "update" })).not.toBeNull();
      await repositoriesRepo.deleteRepository(tx, repoId);
      locked();
      await mayCommit;
    });
    await lockTaken;

    // "Criar regra do repositório": a leitura com trava espera o commit e então não acha a linha.
    const reader = client.withTenant(t.tenantId, (tx) =>
      repositoriesRepo.findRepository(tx, repoId, { lock: "share" }),
    );
    await waitForLockWait('select %from "repositories"%for share%');
    release();
    await unlink;
    expect(await reader).toBeNull();
  });
});

describe("webhookDeliveriesRepo", () => {
  it("entrega repetida é reconhecida pelo único, sem erro", async () => {
    const t = await createTenant();
    const deliveryId = randomUUID();
    const insert = () =>
      client.withTenant(t.tenantId, (tx) =>
        webhookDeliveriesRepo.insertDelivery(tx, {
          id: randomUUID(),
          tenantId: t.tenantId,
          provider: "github",
          deliveryId,
          eventType: "push",
        }),
      );
    const first = await insert();
    expect(first).not.toBeNull();
    expect(await insert()).toBeNull();
    await client.withTenant(t.tenantId, (tx) =>
      webhookDeliveriesRepo.finishDelivery(tx, first!, { status: "failed", error: "unavailable" }),
    );
    const [row] = await client.withTenant(t.tenantId, (tx) =>
      tx.execute(
        rawSql`select status, error, processed_at from webhook_deliveries where id = ${first}`,
      ),
    );
    expect(row).toMatchObject({ status: "failed", error: "unavailable" });
    expect(row!.processed_at).not.toBeNull();
  });
});

describe("webhookDeliveriesRepo: reentrega", () => {
  async function delivered(t: Tenant, status: "received" | "processed" | "failed", ageMs = 0) {
    const deliveryId = randomUUID();
    const id = await client.withTenant(t.tenantId, (tx) =>
      webhookDeliveriesRepo.insertDelivery(tx, {
        id: randomUUID(),
        tenantId: t.tenantId,
        provider: "github",
        deliveryId,
        eventType: "push",
      }),
    );
    await client.withTenant(t.tenantId, async (tx) => {
      if (status !== "received") {
        await webhookDeliveriesRepo.finishDelivery(tx, id!, {
          status,
          error: status === "failed" ? "unavailable" : null,
        });
      }
      await tx.execute(
        rawSql`update webhook_deliveries set received_at = now() - make_interval(secs => ${ageMs / 1000}) where id = ${id}`,
      );
    });
    return { id: id!, deliveryId };
  }

  const claim = (t: Tenant, deliveryId: string) =>
    client.withTenant(t.tenantId, (tx) =>
      webhookDeliveriesRepo.claimDeliveryForRetry(
        tx,
        "github",
        deliveryId,
        new Date(Date.now() - 5 * 60_000),
      ),
    );

  it("retoma entrega failed: volta a received, sem erro nem processed_at, e só uma vez", async () => {
    const t = await createTenant();
    const { id, deliveryId } = await delivered(t, "failed");
    expect(await claim(t, deliveryId)).toBe(id);
    const [row] = await client.withTenant(t.tenantId, (tx) =>
      tx.execute(
        rawSql`select status, error, processed_at from webhook_deliveries where id = ${id}`,
      ),
    );
    expect(row).toMatchObject({ status: "received", error: null, processed_at: null });
    // Outra reentrega logo em seguida: a primeira ainda está em andamento.
    expect(await claim(t, deliveryId)).toBeNull();
  });

  it("retoma received parada há mais de 5 minutos; recente ou processed não", async () => {
    const t = await createTenant();
    const stuck = await delivered(t, "received", 10 * 60_000);
    const recent = await delivered(t, "received", 60_000);
    const processed = await delivered(t, "processed", 10 * 60_000);
    expect(await claim(t, stuck.deliveryId)).toBe(stuck.id);
    expect(await claim(t, recent.deliveryId)).toBeNull();
    expect(await claim(t, processed.deliveryId)).toBeNull();
    expect(await claim(t, randomUUID())).toBeNull();
  });
});

describe("lookups sem tenant", () => {
  it("instalação do GitHub → tenant e integração; Jira conectadas", async () => {
    const t = await createTenant();
    const installationId = String(Math.floor(Math.random() * 1e12));
    const githubId = randomUUID();
    const jiraId = randomUUID();
    await client.withTenant(t.tenantId, async (tx) => {
      await integrationsRepo.upsertConnectedIntegration(tx, {
        id: githubId,
        tenantId: t.tenantId,
        kind: "git",
        provider: "github",
        status: "connected",
        externalAccount: "acme",
        externalAccountId: installationId,
        grantedScopes: [],
        encryptedCredentials: null,
        connectedBy: t.userId,
      });
      await integrationsRepo.upsertConnectedIntegration(tx, {
        id: jiraId,
        tenantId: t.tenantId,
        kind: "issue_tracker",
        provider: "jira",
        status: "connected",
        externalAccount: "https://acme.atlassian.net",
        externalAccountId: randomUUID(),
        grantedScopes: [],
        encryptedCredentials: Buffer.from("x"),
        connectedBy: t.userId,
      });
    });
    expect(await client.findGithubInstallation(installationId)).toEqual({
      tenantId: t.tenantId,
      integrationId: githubId,
    });
    expect(await client.findGithubInstallation("0")).toBeNull();
    expect(await client.listConnectedJiraIntegrations()).toContainEqual({
      tenantId: t.tenantId,
      integrationId: jiraId,
    });
  });
});
