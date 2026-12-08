// Repositório de tokens de CLI (feature 007) contra Postgres real.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cliTokensRepo,
  createDbClient,
  identityRepo,
  projectsRepo,
  repositoriesRepo,
  type DbClient,
} from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;

type Tenant = { tenantId: string; userId: string; workosUserId: string; name: string };

async function createTenant(workosUserId = `user_${randomUUID()}`): Promise<Tenant> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const slug = `t-${tenantId.slice(0, 8)}`;
  const name = `Tenant ${slug}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${tenantId}, ${name}, ${slug}, ${`org_${tenantId}`})`),
  );
  await client.withTenant(tenantId, (tx) =>
    identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId,
      email: `ana-${tenantId.slice(0, 8)}@exemplo.com`,
      name: "Ana",
    }),
  );
  return { tenantId, userId, workosUserId, name };
}

async function addUser(t: Tenant): Promise<string> {
  const id = randomUUID();
  await client.withTenant(t.tenantId, (tx) =>
    identityRepo.insertUser(tx, {
      id,
      tenantId: t.tenantId,
      workosUserId: `user_${id}`,
      email: `bia-${id.slice(0, 8)}@exemplo.com`,
      name: "Bia",
    }),
  );
  return id;
}

const newHash = () => createHash("sha256").update(randomBytes(32)).digest();
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);

function issue(
  t: Tenant,
  overrides: Partial<{ userId: string; label: string; expiresAt: Date; tokenHash: Buffer }> = {},
) {
  return client.withTenant(t.tenantId, (tx) =>
    cliTokensRepo.insertToken(tx, {
      id: randomUUID(),
      tenantId: t.tenantId,
      userId: overrides.userId ?? t.userId,
      tokenHash: overrides.tokenHash ?? newHash(),
      label: overrides.label ?? "notebook-ana",
      pluginVersion: "0.1.0",
      expiresAt: overrides.expiresAt ?? inDays(90),
    }),
  );
}

let acme: Tenant;
let globex: Tenant;

beforeAll(async () => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 2 });
  acme = await createTenant();
  globex = await createTenant(acme.workosUserId);
});

afterAll(async () => {
  await client.close();
});

describe("cliTokensRepo", () => {
  it("grava o token e o devolve sem uso e sem revogação", async () => {
    const token = await issue(acme);
    expect(token).toMatchObject({
      tenantId: acme.tenantId,
      userId: acme.userId,
      label: "notebook-ana",
      pluginVersion: "0.1.0",
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(token.createdAt).toBeInstanceOf(Date);
  });

  it("lista só os ativos do usuário, do mais recente para o mais antigo", async () => {
    const t = await createTenant();
    const other = await addUser(t);
    const first = await issue(t, { label: "primeiro" });
    const second = await issue(t, { label: "segundo" });
    const expired = await issue(t, { label: "vencido", expiresAt: inDays(-1) });
    const revoked = await issue(t, { label: "revogado" });
    await issue(t, { userId: other, label: "de outra pessoa" });
    const now = new Date();
    await client.withTenant(t.tenantId, (tx) => cliTokensRepo.revoke(tx, revoked.id, now));

    const listed = await client.withTenant(t.tenantId, (tx) =>
      cliTokensRepo.listActiveForUser(tx, t.userId, now),
    );
    expect(listed.map((row) => row.id)).toEqual([second.id, first.id]);
    expect(listed.map((row) => row.id)).not.toContain(expired.id);
  });

  it("acha pelo id só no próprio tenant", async () => {
    const token = await issue(acme);
    const mine = await client.withTenant(acme.tenantId, (tx) =>
      cliTokensRepo.findById(tx, token.id),
    );
    const theirs = await client.withTenant(globex.tenantId, (tx) =>
      cliTokensRepo.findById(tx, token.id),
    );
    expect(mine?.id).toBe(token.id);
    expect(theirs).toBeNull();
  });

  it("revoga uma vez só: a segunda chamada não muda a data nem devolve a linha", async () => {
    const token = await issue(acme);
    const when = new Date("2026-12-08T12:00:00.000Z");
    const first = await client.withTenant(acme.tenantId, (tx) =>
      cliTokensRepo.revoke(tx, token.id, when),
    );
    const second = await client.withTenant(acme.tenantId, (tx) =>
      cliTokensRepo.revoke(tx, token.id, new Date()),
    );
    expect(first?.revokedAt).toEqual(when);
    expect(second).toBeNull();
    const stored = await client.withTenant(acme.tenantId, (tx) =>
      cliTokensRepo.findById(tx, token.id),
    );
    expect(stored?.revokedAt).toEqual(when);
  });

  it("revoga todos os ativos do usuário e devolve os ids; os de outra pessoa ficam", async () => {
    const t = await createTenant();
    const other = await addUser(t);
    const a = await issue(t);
    const b = await issue(t);
    const already = await issue(t);
    const theirs = await issue(t, { userId: other });
    const now = new Date();
    await client.withTenant(t.tenantId, (tx) => cliTokensRepo.revoke(tx, already.id, now));

    const ids = await client.withTenant(t.tenantId, (tx) =>
      cliTokensRepo.revokeAllForUser(tx, t.userId, now),
    );
    expect([...ids].sort()).toEqual([a.id, b.id].sort());
    const remaining = await client.withTenant(t.tenantId, (tx) =>
      cliTokensRepo.listActiveForUser(tx, other, now),
    );
    expect(remaining.map((row) => row.id)).toEqual([theirs.id]);
  });

  it("renova o uso e a validade; token revogado não é renovado", async () => {
    const token = await issue(acme);
    const usedAt = new Date("2026-12-08T12:00:00.000Z");
    const expiresAt = new Date("2027-03-08T12:00:00.000Z");
    await client.withTenant(acme.tenantId, (tx) =>
      cliTokensRepo.touch(tx, token.id, { lastUsedAt: usedAt, expiresAt }),
    );
    let stored = await client.withTenant(acme.tenantId, (tx) =>
      cliTokensRepo.findById(tx, token.id),
    );
    expect(stored).toMatchObject({ lastUsedAt: usedAt, expiresAt });

    await client.withTenant(acme.tenantId, (tx) => cliTokensRepo.revoke(tx, token.id, usedAt));
    await client.withTenant(acme.tenantId, (tx) =>
      cliTokensRepo.touch(tx, token.id, { lastUsedAt: new Date(), expiresAt: inDays(180) }),
    );
    stored = await client.withTenant(acme.tenantId, (tx) => cliTokensRepo.findById(tx, token.id));
    expect(stored).toMatchObject({ lastUsedAt: usedAt, expiresAt });
  });
});

describe("lookups sem tenant (feature 007)", () => {
  it("token pelo hash: id, tenant, usuário, validade e revogação", async () => {
    const tokenHash = newHash();
    const token = await issue(acme, { tokenHash });
    const found = await client.findCliTokenByHash(tokenHash);
    expect(found).toEqual({
      id: token.id,
      tenantId: acme.tenantId,
      userId: acme.userId,
      expiresAt: token.expiresAt,
      revokedAt: null,
    });
    expect(await client.findCliTokenByHash(newHash())).toBeNull();
  });

  it("empresas da pessoa pelo id do provedor de identidade", async () => {
    const tenants = await client.listTenantsForWorkosUser(acme.workosUserId);
    expect(tenants.map((t) => t.tenantId).sort()).toEqual([acme.tenantId, globex.tenantId].sort());
    expect(tenants.find((t) => t.tenantId === globex.tenantId)).toEqual({
      tenantId: globex.tenantId,
      name: globex.name,
      userId: globex.userId,
    });
    expect(await client.listTenantsForWorkosUser(`user_${randomUUID()}`)).toEqual([]);
  });
});

describe("repositoriesRepo.findLinkedByFullName (feature 007)", () => {
  it("acha pelo provedor e por dono/nome sem diferenciar maiúsculas, com o nome do projeto", async () => {
    const t = await createTenant();
    const projectId = randomUUID();
    const repositoryId = randomUUID();
    const fullName = `Acme/Payments-${randomUUID().slice(0, 8)}`;
    await client.withTenant(t.tenantId, async (tx) => {
      await projectsRepo.insertProject(tx, {
        id: projectId,
        tenantId: t.tenantId,
        name: "Pagamentos",
      });
      await repositoriesRepo.insertRepository(tx, {
        id: repositoryId,
        tenantId: t.tenantId,
        projectId,
        provider: "github",
        externalId: randomUUID(),
        fullName,
        defaultBranch: "main",
      });
    });

    const find = (tenantId: string, name: string) =>
      client.withTenant(tenantId, (tx) =>
        repositoriesRepo.findLinkedByFullName(tx, "github", name),
      );
    expect(await find(t.tenantId, fullName.toLowerCase())).toMatchObject({
      id: repositoryId,
      fullName,
      projectId,
      projectName: "Pagamentos",
    });
    expect(await find(t.tenantId, fullName.toUpperCase())).toMatchObject({ id: repositoryId });
    expect(await find(t.tenantId, `${fullName}x`)).toBeNull();
    // Curinga do LIKE não vale: a comparação é por igualdade.
    expect(await find(t.tenantId, fullName.replace("Payments", "%"))).toBeNull();
    expect(await find(acme.tenantId, fullName)).toBeNull();
  });
});
