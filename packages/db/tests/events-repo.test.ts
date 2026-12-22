// Leitura da auditoria (feature 015): filtros, escopo de quem lê, ordem e total, contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDbClient,
  eventsRepo,
  identityRepo,
  issuesRepo,
  projectsRepo,
  type AuditEventFilter,
  type AuditVisibilityFilter,
  type DbClient,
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
const p1 = randomUUID();
const p2 = randomUUID();
const issueId = randomUUID();
const ruleVersionId = randomUUID();
const KEY = `AUD-${Math.floor(Math.random() * 1e9)}`;
const ids: Record<string, string> = {};

const ALL: AuditVisibilityFilter = { kind: "all" };
const ONLY_P1: AuditVisibilityFilter = { kind: "projects", projectIds: [p1] };

interface Seed {
  name: string;
  minute: number;
  eventType: string;
  actorType?: "user" | "agent" | "system" | "webhook";
  actorId?: string | null;
  onBehalfOf?: string | null;
  projectId?: string | null;
  issueId?: string | null;
  specVersion?: number | null;
  ruleVersionIds?: string[] | null;
  payload?: Record<string, unknown>;
}

const at = (minute: number) => new Date(Date.UTC(2026, 10, 3, 10, minute, 0));

async function seed(tenant: string, event: Seed): Promise<void> {
  const rules = event.ruleVersionIds
    ? rawSql`${`{${event.ruleVersionIds.join(",")}}`}::uuid[]`
    : rawSql`null`;
  const rows = await client.withTenant(tenant, (tx) =>
    tx.execute<{ id: string }>(rawSql`
      insert into domain_events
        (tenant_id, project_id, issue_id, actor_type, actor_id, on_behalf_of_user_id, event_type,
         spec_version, rule_version_ids, payload, occurred_at)
      values
        (${tenant}, ${event.projectId ?? null}, ${event.issueId ?? null},
         ${event.actorType ?? "user"}::actor_type,
         ${event.actorId === undefined ? userId : event.actorId}, ${event.onBehalfOf ?? null},
         ${event.eventType}, ${event.specVersion ?? null}, ${rules},
         ${JSON.stringify(event.payload ?? {})}::jsonb, ${at(event.minute).toISOString()}::timestamptz)
      returning id::text as id`),
  );
  ids[event.name] = rows[0]!.id;
}

async function createTenant(id: string): Promise<void> {
  const slug = `t-${id.slice(0, 8)}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${id}, ${`Tenant ${slug}`}, ${slug}, ${`org_${id}`})`),
  );
}

beforeAll(async () => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
  await createTenant(tenantId);
  await createTenant(otherTenantId);
  await client.withTenant(tenantId, async (tx) => {
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `ana-${tenantId.slice(0, 8)}@exemplo.com`,
      name: "Ana",
    });
    await projectsRepo.insertProject(tx, { id: p1, tenantId, name: "Pagamentos" });
    await projectsRepo.insertProject(tx, { id: p2, tenantId, name: "Checkout" });
    await issuesRepo.insertIssue(tx, {
      id: issueId,
      tenantId,
      projectId: p1,
      externalProvider: "jira",
      externalId: randomUUID(),
      externalKey: KEY,
      externalUrl: `https://acme.atlassian.net/browse/${KEY}`,
      title: "Pagar por Pix",
      issueType: "feature",
      state: "ready",
    });
  });
  const events: Seed[] = [
    { name: "transition", minute: 0, eventType: "issue.transitioned", projectId: p1, issueId },
    {
      name: "gate",
      minute: 1,
      eventType: "gate.recorded",
      actorType: "agent",
      actorId: "acceptance-verifier",
      onBehalfOf: userId,
      projectId: p1,
      issueId,
      specVersion: 2,
    },
    // Linha anterior à 015: o projeto só no payload.
    {
      name: "legacyP1",
      minute: 2,
      eventType: "project.updated",
      payload: { projectId: p1 },
    },
    { name: "linkedP2", minute: 3, eventType: "repository.linked", projectId: p2 },
    {
      name: "tenantRule",
      minute: 4,
      eventType: "rule.version_created",
      ruleVersionIds: [ruleVersionId],
    },
    { name: "user", minute: 5, eventType: "user.deactivated" },
    { name: "legacyP2", minute: 6, eventType: "project.created", payload: { projectId: p2 } },
    // `projectId` no payload de um tipo que nunca dependeu dele: não vale como evento do projeto.
    { name: "tenantRole", minute: 7, eventType: "role.assigned", payload: { projectId: p1 } },
    {
      name: "system",
      minute: 8,
      eventType: "issue.external_synced",
      actorType: "system",
      actorId: "worker:issue.sync",
      projectId: p1,
      issueId,
    },
    {
      name: "systemNull",
      minute: 8,
      eventType: "knowledge.document_indexed",
      actorType: "system",
      actorId: null,
    },
  ];
  for (const event of events) await seed(tenantId, event);
  await seed(otherTenantId, {
    name: "foreign",
    minute: 1,
    eventType: "user.deactivated",
    actorId: null,
    actorType: "system",
  });
});

afterAll(async () => {
  await client.close();
});

const list = (filter: Partial<AuditEventFilter> = {}, visibility: AuditVisibilityFilter = ALL) =>
  client.withTenant(tenantId, (tx) =>
    eventsRepo.listAuditEvents(tx, {
      order: "asc",
      limit: 100,
      offset: 0,
      ...filter,
      visibility,
    }),
  );
const names = (rows: Array<{ id: bigint }>) =>
  rows.map((row) => Object.entries(ids).find(([, id]) => id === String(row.id))?.[0]);

describe("eventsRepo.listAuditEvents", () => {
  it("devolve os eventos do tenant em ordem cronológica, com a chave da tarefa e o total", async () => {
    const { rows, total } = await list();
    expect(total).toBe(10);
    expect(names(rows)).toEqual([
      "transition",
      "gate",
      "legacyP1",
      "linkedP2",
      "tenantRule",
      "user",
      "legacyP2",
      "tenantRole",
      "system",
      "systemNull",
    ]);
    expect(rows[0]!.issueKey).toBe(KEY);
    expect(rows[2]!.issueKey).toBeNull();
    expect(rows[1]).toMatchObject({ specVersion: 2, onBehalfOfUserId: userId });
    expect(rows[4]!.ruleVersionIds).toEqual([ruleVersionId]);
  });

  it("`desc` inverte, e eventos do mesmo instante seguem o id", async () => {
    const { rows } = await list({ order: "desc" });
    expect(names(rows).slice(0, 3)).toEqual(["systemNull", "system", "tenantRole"]);
  });

  it("pagina sem mudar o total", async () => {
    const first = await list({ limit: 3 });
    const second = await list({ limit: 3, offset: 3 });
    expect(first.total).toBe(10);
    expect(second.total).toBe(10);
    expect(names(first.rows)).toEqual(["transition", "gate", "legacyP1"]);
    expect(names(second.rows)).toEqual(["linkedP2", "tenantRule", "user"]);
  });

  it("filtra por tarefa, tipo e período (`from` inclusivo, `to` exclusivo)", async () => {
    expect(names((await list({ issueKey: KEY })).rows)).toEqual(["transition", "gate", "system"]);
    expect((await list({ issueKey: "NAO-1" })).total).toBe(0);
    expect(names((await list({ eventType: "user.deactivated" })).rows)).toEqual(["user"]);
    const period = await list({ from: at(2), to: at(4) });
    expect(names(period.rows)).toEqual(["legacyP1", "linkedP2"]);
    expect(period.total).toBe(2);
  });

  it("filtra por pessoa (com o que o agente fez em nome dela) e por agente", async () => {
    const person = await list({ actorId: userId });
    expect(names(person.rows)).toEqual([
      "transition",
      "gate",
      "legacyP1",
      "linkedP2",
      "tenantRule",
      "user",
      "legacyP2",
      "tenantRole",
    ]);
    expect(names((await list({ actorId: "acceptance-verifier" })).rows)).toEqual(["gate"]);
    expect((await list({ actorId: "spec-writer" })).total).toBe(0);
  });

  it("filtra por projeto: a coluna e, nos eventos de projeto antigos, o payload", async () => {
    expect(names((await list({ projectId: p1 })).rows)).toEqual([
      "transition",
      "gate",
      "legacyP1",
      "system",
    ]);
    expect(names((await list({ projectId: p2 })).rows)).toEqual(["linkedP2", "legacyP2"]);
  });

  it("escopo de projeto: os projetos da pessoa e as regras do tenant, mais nada", async () => {
    const { rows, total } = await list({}, ONLY_P1);
    expect(names(rows)).toEqual(["transition", "gate", "legacyP1", "tenantRule", "system"]);
    expect(total).toBe(5);
    // O filtro por outro projeto não fura o escopo.
    expect((await list({ projectId: p2 }, ONLY_P1)).total).toBe(0);
    expect(names((await list({ eventType: "rule.version_created" }, ONLY_P1)).rows)).toEqual([
      "tenantRule",
    ]);
    expect((await list({ eventType: "user.deactivated" }, ONLY_P1)).total).toBe(0);
  });

  it("não devolve evento de outro tenant", async () => {
    const { rows } = await list();
    expect(rows.map((row) => String(row.id))).not.toContain(ids.foreign);
    const other = await client.withTenant(otherTenantId, (tx) =>
      eventsRepo.listAuditEvents(tx, { order: "asc", limit: 100, offset: 0, visibility: ALL }),
    );
    expect(other.rows.map((row) => String(row.id))).toEqual([ids.foreign]);
  });
});

describe("eventsRepo.findAuditEvent", () => {
  const find = (name: string, visibility: AuditVisibilityFilter = ALL, tenant = tenantId) =>
    client.withTenant(tenant, (tx) => eventsRepo.findAuditEvent(tx, ids[name]!, visibility));

  it("acha o evento com a chave da tarefa", async () => {
    expect(await find("gate")).toMatchObject({ eventType: "gate.recorded", issueKey: KEY });
    expect(await find("user")).toMatchObject({ eventType: "user.deactivated", issueKey: null });
  });

  it("aplica o mesmo escopo da lista", async () => {
    expect(await find("legacyP1", ONLY_P1)).not.toBeNull();
    expect(await find("tenantRule", ONLY_P1)).not.toBeNull();
    expect(await find("linkedP2", ONLY_P1)).toBeNull();
    expect(await find("legacyP2", ONLY_P1)).toBeNull();
    expect(await find("user", ONLY_P1)).toBeNull();
    expect(await find("tenantRole", ONLY_P1)).toBeNull();
  });

  it("evento de outro tenant ou inexistente: nulo", async () => {
    expect(await find("foreign")).toBeNull();
    expect(
      await client.withTenant(tenantId, (tx) =>
        eventsRepo.findAuditEvent(tx, "9223372036854775806", ALL),
      ),
    ).toBeNull();
    // Acima do maior `bigint`: o banco recusaria o valor; para a auditoria, é só um evento que não existe.
    for (const id of ["9223372036854775808", "9999999999999999999"])
      expect(
        await client.withTenant(tenantId, (tx) => eventsRepo.findAuditEvent(tx, id, ALL)),
        id,
      ).toBeNull();
  });
});

describe("eventsRepo.listAuditActorUserIds", () => {
  const bia = randomUUID();
  const actors = (visibility: AuditVisibilityFilter, tenant = tenantId) =>
    client.withTenant(tenant, (tx) => eventsRepo.listAuditActorUserIds(tx, visibility));

  beforeAll(async () => {
    // Bia só agiu no projeto p2, uma vez direto e outra por um agente.
    await seed(tenantId, {
      name: "biaP2",
      minute: 20,
      eventType: "repository.linked",
      actorId: bia,
      projectId: p2,
    });
    await seed(tenantId, {
      name: "biaAgentP2",
      minute: 21,
      eventType: "gate.recorded",
      actorType: "agent",
      actorId: "test-runner",
      onBehalfOf: bia,
      projectId: p2,
    });
  });

  it("quem é ator ou executou um agente, sem repetir; agente, sistema e ator nulo não entram", async () => {
    expect((await actors(ALL)).sort()).toEqual([userId, bia].sort());
  });

  it("aplica o escopo de quem lê", async () => {
    expect(await actors(ONLY_P1)).toEqual([userId]);
    expect(await actors({ kind: "projects", projectIds: [p2] })).toEqual(
      expect.arrayContaining([userId, bia]),
    );
    expect(await actors({ kind: "projects", projectIds: [] })).toEqual([userId]);
  });

  it("não devolve ninguém de outro tenant", async () => {
    expect(await actors(ALL, otherTenantId)).toEqual([]);
  });
});

// Decisão de 2026-12-21 (revisão independente): papel atribuído ou removido é evento de usuário. Grava o projeto
// na coluna quando o papel é de um projeto, mas só quem tem `audit.read` no tenant inteiro o vê. Por último no
// arquivo: os casos acima contam os eventos do tenant.
describe("escopo de projeto × eventos de papel", () => {
  const roleAdmin = randomUUID();
  const find = (name: string, visibility: AuditVisibilityFilter = ALL) =>
    client.withTenant(tenantId, (tx) => eventsRepo.findAuditEvent(tx, ids[name]!, visibility));

  beforeAll(async () => {
    await seed(tenantId, {
      name: "projectRole",
      minute: 30,
      eventType: "role.assigned",
      actorId: roleAdmin,
      projectId: p1,
      payload: { projectId: p1 },
    });
    await seed(tenantId, {
      name: "projectRoleRemoved",
      minute: 31,
      eventType: "role.unassigned",
      actorId: roleAdmin,
      projectId: p1,
    });
    await seed(tenantId, {
      name: "mappingP1",
      minute: 32,
      eventType: "status_mapping.updated",
      actorId: roleAdmin,
      projectId: p1,
    });
  });

  it("a lista do escopo de projeto não traz os de papel, nem pedindo o tipo ou o projeto", async () => {
    const mine = names((await list({ from: at(30) }, ONLY_P1)).rows);
    // A configuração do projeto continua visível.
    expect(mine).toEqual(["mappingP1"]);
    expect((await list({ eventType: "role.assigned" }, ONLY_P1)).total).toBe(0);
    expect((await list({ eventType: "role.unassigned", projectId: p1 }, ONLY_P1)).total).toBe(0);
  });

  it("o tenant inteiro vê, também no filtro por projeto", async () => {
    expect(names((await list({ from: at(30), projectId: p1 })).rows)).toEqual([
      "projectRole",
      "projectRoleRemoved",
      "mappingP1",
    ]);
  });

  it("o detalhe segue a lista", async () => {
    expect(await find("projectRole", ONLY_P1)).toBeNull();
    expect(await find("projectRoleRemoved", ONLY_P1)).toBeNull();
    expect(await find("projectRole")).not.toBeNull();
    expect(await find("mappingP1", ONLY_P1)).not.toBeNull();
  });

  it("quem só aparece em eventos de papel não entra nas pessoas do escopo de projeto", async () => {
    const actors = (visibility: AuditVisibilityFilter) =>
      client.withTenant(tenantId, (tx) => eventsRepo.listAuditActorUserIds(tx, visibility));
    expect(await actors(ALL)).toContain(roleAdmin);
    expect(await actors({ kind: "projects", projectIds: [p2] })).not.toContain(roleAdmin);
  });
});
