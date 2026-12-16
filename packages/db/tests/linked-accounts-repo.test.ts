// Contas vinculadas e primeiros passos (feature 016), contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, identityRepo, isUniqueViolation, type DbClient } from "../src/index.js";

let client: DbClient;
beforeAll(() => {
  client = createDbClient(process.env.DATABASE_URL!);
});
afterAll(() => client.close());

async function createTenant(people: string[]) {
  const tenantId = randomUUID();
  const slug = `t-${tenantId.slice(0, 8)}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${tenantId}, ${slug}, ${slug}, ${`org_${tenantId}`})`),
  );
  const users: Record<string, { id: string; email: string }> = {};
  for (const name of people) {
    const id = randomUUID();
    const email = `${name}-${slug}@exemplo.com`;
    await client.withTenant(tenantId, (tx) =>
      identityRepo.insertUser(tx, { id, tenantId, workosUserId: `user_${id}`, email, name }),
    );
    users[name] = { id, email };
  }
  return { tenantId, users };
}

const account = (accountId: string, accountName = "Ana no Jira") => ({ accountId, accountName });

describe("conta vinculada pelo próprio usuário", () => {
  it("vincula com o nome; trocar substitui; desvincular tira a conta e o vínculo automático", async () => {
    const { tenantId, users } = await createTenant(["ana"]);
    const id = users.ana!.id;
    await client.withTenant(tenantId, async (tx) => {
      expect(await identityRepo.setTrackerAccount(tx, id, account("acc-1"))).toMatchObject({
        issueTrackerAccountId: "acc-1",
        issueTrackerAccountName: "Ana no Jira",
      });
      expect(await identityRepo.setTrackerAccount(tx, id, account("acc-2", "Outra"))).toMatchObject(
        {
          issueTrackerAccountId: "acc-2",
          issueTrackerAccountName: "Outra",
        },
      );
      const cleared = await identityRepo.clearTrackerAccount(tx, id, { disableAutoLink: true });
      expect(cleared).toMatchObject({
        issueTrackerAccountId: null,
        issueTrackerAccountName: null,
      });
      expect(cleared!.issueTrackerAutoLinkDisabledAt).toBeInstanceOf(Date);
    });
  });

  it("uma conta por usuário do tenant; em outro tenant, a mesma conta é aceita", async () => {
    const acme = await createTenant(["ana", "bia"]);
    const globex = await createTenant(["caio"]);
    const link = (tenantId: string, userId: string) =>
      client.withTenant(tenantId, (tx) =>
        identityRepo.setTrackerAccount(tx, userId, account("acc-1")),
      );
    await link(acme.tenantId, acme.users.ana!.id);
    await link(globex.tenantId, globex.users.caio!.id);
    const error = await link(acme.tenantId, acme.users.bia!.id).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(isUniqueViolation(error, "users_tracker_account_key")).toBe(true);
    // O tenant alheio não é alterado nem pelo id do usuário.
    expect(await link(globex.tenantId, acme.users.bia!.id)).toBeNull();
  });
});

describe("vínculo por e-mail", () => {
  const autoLink = (tenantId: string, accountId: string, email: string) =>
    client.withTenant(tenantId, (tx) =>
      identityRepo.linkTrackerAccount(tx, { ...account(accountId), email }),
    );

  it("grava o nome da conta", async () => {
    const { tenantId, users } = await createTenant(["ana"]);
    expect(await autoLink(tenantId, "acc-1", users.ana!.email)).toMatchObject({
      issueTrackerAccountId: "acc-1",
      issueTrackerAccountName: "Ana no Jira",
    });
  });

  it("não vale para quem desvinculou a própria conta, até vincular de novo", async () => {
    const { tenantId, users } = await createTenant(["ana"]);
    const { id, email } = users.ana!;
    await client.withTenant(tenantId, (tx) =>
      identityRepo.clearTrackerAccount(tx, id, { disableAutoLink: true }),
    );
    expect(await autoLink(tenantId, "acc-1", email)).toBeNull();
    const linked = await client.withTenant(tenantId, (tx) =>
      identityRepo.setTrackerAccount(tx, id, account("acc-1")),
    );
    expect(linked!.issueTrackerAutoLinkDisabledAt).toBeNull();
  });

  it("solta por desativação não tira a pessoa do vínculo automático", async () => {
    const { tenantId, users } = await createTenant(["ana"]);
    await client.withTenant(tenantId, (tx) =>
      identityRepo.clearTrackerAccount(tx, users.ana!.id, { disableAutoLink: false }),
    );
    expect(await autoLink(tenantId, "acc-1", users.ana!.email)).not.toBeNull();
  });

  it("conta que já é de outro usuário não é vinculada, sem erro", async () => {
    const { tenantId, users } = await createTenant(["ana", "bia"]);
    await client.withTenant(tenantId, (tx) =>
      identityRepo.setTrackerAccount(tx, users.bia!.id, account("acc-1")),
    );
    expect(await autoLink(tenantId, "acc-1", users.ana!.email)).toBeNull();
  });
});

describe("primeiros passos", () => {
  it("marcar não repete; dispensar guarda só a primeira data", async () => {
    const { tenantId, users } = await createTenant(["ana", "bia"]);
    const id = users.ana!.id;
    await client.withTenant(tenantId, async (tx) => {
      await identityRepo.acknowledgeFirstStep(tx, id, "review_rules");
      await identityRepo.acknowledgeFirstStep(tx, id, "review_rules");
      const row = await identityRepo.acknowledgeFirstStep(tx, id, "check_repository");
      expect(row!.firstStepsAcknowledged).toEqual(["review_rules", "check_repository"]);
      const first = await identityRepo.dismissFirstSteps(tx, id);
      const second = await identityRepo.dismissFirstSteps(tx, id);
      expect(second!.firstStepsDismissedAt).toEqual(first!.firstStepsDismissedAt);
      const bia = await identityRepo.findUserById(tx, users.bia!.id);
      expect(bia).toMatchObject({ firstStepsDismissedAt: null, firstStepsAcknowledged: [] });
    });
  });
});
