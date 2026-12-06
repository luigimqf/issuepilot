// T14: API do perfil da empresa (RF-007, feature 004).
import { companyProfileSchema } from "@issue-pilot/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  seedTenant,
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
      lead: { roles: [{ roleKey: "tech_lead" }] },
      dev: { roles: [{ roleKey: "developer" }] },
      auditor: { roles: [{ roleKey: "auditor" }] },
      poPag: { roles: [{ roleKey: "po", project: "Pagamentos" }] },
    },
  });

const get = (tenant: SeededTenant, user = "po") =>
  call(t.baseUrl, "GET", "/company-profile", { token: tenant.users[user]!.token });

const put = (tenant: SeededTenant, body: unknown, user = "po") =>
  call(t.baseUrl, "PUT", "/company-profile", { token: tenant.users[user]!.token, body });

const EMPTY = {
  companyDescription: null,
  domainGlossary: [],
  definitionOfReady: [],
  definitionOfDone: [],
  prStandard: null,
};

const FULL = {
  companyDescription: "Fintech de repasses a lojistas",
  domainGlossary: [{ term: "Repasse", definition: "Transferência do valor líquido ao lojista" }],
  definitionOfReady: [{ criterion: "Tem critérios de aceite" }],
  definitionOfDone: [{ criterion: "Documentação atualizada" }],
  prStandard: "Título no imperativo, com a chave da tarefa",
};

describe("GET /company-profile", () => {
  it("sem perfil salvo devolve o perfil vazio", async () => {
    const tenant = await newTenant();
    const res = await get(tenant);
    expect(res.status).toBe(200);
    expect(companyProfileSchema.parse(res.body)).toEqual(EMPTY);
  });

  it("qualquer papel do tenant lê", async () => {
    const tenant = await newTenant();
    await put(tenant, FULL);
    for (const user of ["admin", "po", "lead", "dev", "auditor", "poPag"]) {
      const res = await get(tenant, user);
      expect(res.status, user).toBe(200);
      expect(res.body, user).toEqual(FULL);
    }
  });

  it("sem sessão → 401", async () => {
    expect((await call(t.baseUrl, "GET", "/company-profile")).status).toBe(401);
  });
});

describe("PUT /company-profile", () => {
  it("cria no primeiro salvamento e grava company_profile.updated só com os nomes dos campos", async () => {
    const tenant = await newTenant();
    const res = await put(tenant, FULL);
    expect(res.status).toBe(200);
    expect(companyProfileSchema.parse(res.body)).toEqual(FULL);
    const events = await eventsOf(t.db, tenant.id, "company_profile.updated");
    expect(events).toHaveLength(1);
    expect(events[0]!.actorId).toBe(tenant.users.po!.id);
    expect(events[0]!.payload).toEqual({
      changed: [
        "companyDescription",
        "domainGlossary",
        "definitionOfReady",
        "definitionOfDone",
        "prStandard",
      ],
    });
    expect(JSON.stringify(events[0]!.payload)).not.toContain("Repasse");
  });

  it("substitui o perfil inteiro: chave ausente vira nulo ou lista vazia", async () => {
    const tenant = await newTenant();
    await put(tenant, FULL);
    const res = await put(
      tenant,
      { definitionOfDone: [{ criterion: "Revisado por um par" }] },
      "admin",
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ...EMPTY,
      definitionOfDone: [{ criterion: "Revisado por um par" }],
    });
    expect((await get(tenant, "dev")).body).toEqual(res.body);
    expect(await eventsOf(t.db, tenant.id, "company_profile.updated")).toHaveLength(2);
  });

  it("apara os textos e transforma vazio em nulo", async () => {
    const tenant = await newTenant();
    const res = await put(tenant, {
      companyDescription: "   ",
      domainGlossary: [{ term: "  Repasse ", definition: " Transferência " }],
    });
    expect(res.body).toMatchObject({
      companyDescription: null,
      domainGlossary: [{ term: "Repasse", definition: "Transferência" }],
    });
  });

  it("limites → 400 VALIDATION_ERROR e nada é gravado", async () => {
    const tenant = await newTenant();
    for (const body of [
      { companyDescription: "x".repeat(5001) },
      { domainGlossary: [{ term: "", definition: "d" }] },
      { domainGlossary: Array(201).fill({ term: "t", definition: "d" }) },
      { definitionOfReady: [{ criterion: "x".repeat(301) }] },
      { definitionOfDone: Array(51).fill({ criterion: "c" }) },
      { definitionOfDone: [{}] },
    ]) {
      const res = await put(tenant, body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "VALIDATION_ERROR" });
    }
    expect((await get(tenant)).body).toEqual(EMPTY);
    expect(await eventsOf(t.db, tenant.id, "company_profile.updated")).toHaveLength(0);
  });

  it("Tech Lead, Developer e Auditor → 403 FORBIDDEN", async () => {
    const tenant = await newTenant();
    for (const user of ["lead", "dev", "auditor"]) {
      expect(await put(tenant, FULL, user), user).toMatchObject({
        status: 403,
        body: { code: "FORBIDDEN" },
      });
    }
    expect((await get(tenant)).body).toEqual(EMPTY);
  });

  it("PO restrito a um projeto → 403 (a permissão é do tenant inteiro)", async () => {
    const tenant = await newTenant();
    expect((await put(tenant, FULL, "poPag")).status).toBe(403);
  });

  it("um tenant não lê nem altera o perfil do outro", async () => {
    const [acme, globex] = [await newTenant(), await newTenant()];
    await put(acme, FULL);
    expect((await get(globex)).body).toEqual(EMPTY);
    await put(globex, { prStandard: "Padrão da Globex" });
    expect((await get(acme)).body).toEqual(FULL);
  });
});
