// T24/T25 — telas Integrações e Mapeamento de status (mockups aprovados em design/telas/integracoes.html e
// design/telas/mapeamento-de-status.html). Os cenários da spec ficam no aceite (RF-005, RF-006).
import AxeBuilder from "@axe-core/playwright";
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import postgres from "postgres";
import { World, type TenantFixture } from "../support/world.js";
import { apiUrl } from "./urls.js";

let db: DbClient;
let sql: postgres.Sql;

test.beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
  sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
});

test.afterAll(async () => {
  await db.close();
  await sql.end();
});

async function setup(request: APIRequestContext) {
  const world = new World(request, db, sql);
  const tenant: TenantFixture = await world.createTenant("Acme");
  return { world, tenant };
}

async function expectNoSeriousViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, `${label}: ${serious.map((v) => `${v.id}: ${v.help}`).join("; ")}`).toEqual([]);
}

const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

test.describe("Integrações", () => {
  test("Jira conectado: testar conexão mostra o aviso de sucesso e os dados da conexão", async ({
    page,
    request,
  }) => {
    const { world, tenant } = await setup(request);
    await world.connectIntegration(tenant, "jira");
    await world.signIn(page, tenant.people.admin!);
    await page.goto("/integracoes");

    const jira = card(page, "Jira");
    await expect(jira.getByText("Conectada", { exact: true })).toBeVisible();
    await expect(jira).toContainText(`Admin Acme ·`);
    await expect(jira).toContainText("Nunca testada");
    await jira.getByRole("button", { name: "Testar conexão" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Conexão com o Jira funcionando." }),
    ).toBeVisible();
    await expect(jira).toContainText("· ok");
    await expect(
      card(page, "GitHub").getByRole("button", { name: "Conectar GitHub" }),
    ).toBeVisible();
  });

  test("o cookie do state vai do console ao callback da API e sai na volta (R1)", async ({
    page,
    request,
  }) => {
    const { world, tenant } = await setup(request);
    await world.signIn(page, tenant.people.admin!);
    await page.goto("/integracoes");

    const callbackPath = new URL(`${apiUrl}/integrations/jira/oauth/callback`).pathname;
    let sentCookie: string | undefined;
    await page.route(
      (url) => url.href.startsWith(apiUrl) && url.pathname === callbackPath,
      async (route) => {
        sentCookie = (await route.request().headerValue("cookie")) ?? undefined;
        const [binding] = await page.context().cookies(route.request().url());
        expect(binding).toMatchObject({
          name: "ip_oauth_binding",
          path: callbackPath,
          httpOnly: true,
          sameSite: "Lax",
          secure: false,
        });
        await route.continue();
      },
    );
    await card(page, "Jira").getByRole("button", { name: "Conectar Jira" }).click();
    await expect(page.getByText("Jira conectado.", { exact: true }).first()).toBeVisible();
    expect(sentCookie).toMatch(/(^|; )ip_oauth_binding=[A-Za-z0-9_-]{43}(;|$)/);
    // O console não guarda o cookie em outras rotas, e o redirect da API o apagou.
    expect((await page.context().cookies()).map((c) => c.name)).not.toContain("ip_oauth_binding");
  });

  test("volta com erro sem fornecedor reconhecido mostra o texto genérico, não o do Jira", async ({
    page,
    request,
  }) => {
    const { world, tenant } = await setup(request);
    await world.signIn(page, tenant.people.admin!);
    for (const query of ["resultado=erro", "resultado=erro&fornecedor=GitHub"]) {
      await page.goto(`/integracoes?${query}`);
      await expect(
        page.getByRole("alert").filter({
          hasText: "Não foi possível conectar a integração. Tente de novo.",
        }),
      ).toBeVisible();
      await expect(
        page.getByText("Não foi possível conectar o Jira", { exact: false }),
      ).toHaveCount(0);
    }
    // Pela API: o callback com fornecedor desconhecido volta sem `fornecedor`.
    const back = await request.fetch(`${apiUrl}/integrations/GitHub/oauth/callback?state=x`, {
      maxRedirects: 0,
      failOnStatusCode: false,
    });
    const location = new URL(back.headers()["location"]!);
    expect(location.searchParams.get("resultado")).toBe("erro");
    expect(location.searchParams.has("fornecedor")).toBe(false);
  });

  test("com erro oferece Reconectar; desconectar o Jira pede confirmação com o texto da spec", async ({
    page,
    request,
  }) => {
    const { world, tenant } = await setup(request);
    await world.connectIntegration(tenant, "jira", { code: "fake-missing-scopes" });
    await world.signIn(page, tenant.people.admin!);
    await page.goto("/integracoes");

    const jira = card(page, "Jira");
    await expect(jira.getByText("Com erro", { exact: true })).toBeVisible();
    await expect(jira.getByRole("button", { name: "Reconectar" })).toBeVisible();
    await jira.getByRole("button", { name: "Desconectar" }).click();
    const dialog = page.getByRole("dialog", { name: "Desconectar Jira?" });
    await expect(dialog).toContainText(
      "A pipeline vai parar de sincronizar com o Jira. Deseja continuar?",
    );
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(dialog).toBeHidden();
    await expect(jira.getByText("Com erro", { exact: true })).toBeVisible();
  });

  test("PO não vê Integrações no menu nem abre a tela", async ({ page, request }) => {
    const { world, tenant } = await setup(request);
    const po = await world.addPerson(tenant, "po", "po");
    await world.signIn(page, po);
    await page.goto("/");
    const menu = page.getByRole("navigation", { name: "Menu principal" });
    await expect(menu.getByRole("link", { name: "Mapeamento de status" })).toBeVisible();
    await expect(menu.getByRole("link", { name: "Integrações" })).toHaveCount(0);
    await page.goto("/integracoes");
    await expect(page.getByText("Você não tem permissão para esta ação.")).toBeVisible();
  });

  test("acessibilidade: sem violações sérias (conectada, com erro, diálogo, claro e escuro)", async ({
    page,
    request,
  }) => {
    const { world, tenant } = await setup(request);
    await world.connectIntegration(tenant, "jira", { code: "fake-missing-scopes" });
    await world.connectIntegration(tenant, "github");
    await world.signIn(page, tenant.people.admin!);
    for (const scheme of ["light", "dark"] as const) {
      await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
      await page.goto("/integracoes?resultado=conectado&fornecedor=github");
      await expect(page.getByText("GitHub conectado.", { exact: true })).toBeVisible();
      await expectNoSeriousViolations(page, `integrações (${scheme})`);
      await card(page, "GitHub").getByRole("button", { name: "Desconectar" }).click();
      await expect(page.getByRole("dialog", { name: "Desconectar GitHub?" })).toBeVisible();
      await expectNoSeriousViolations(page, `diálogo (${scheme})`);
      await page.keyboard.press("Escape");
    }
  });
});

test.describe("Mapeamento de status", () => {
  const row = (page: Page, state: string) =>
    page.getByRole("row", { name: new RegExp(`\\(${state}\\)`) });

  test("tenant novo: 12 estados com as labels padrão; Jira desconectado avisa e desabilita os status", async ({
    page,
    request,
  }) => {
    const { world, tenant } = await setup(request);
    await world.signIn(page, tenant.people.admin!);
    await page.goto("/mapeamento-de-status");
    await expect(page.getByText("12 estados")).toBeVisible();
    await expect(row(page, "spec_review")).toContainText("Revisão do plano");
    await expect(row(page, "spec_review")).toContainText("ip:spec_review");
    await expect(
      page.getByText("Conecte o Jira para escolher os status.", { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Ir para Integrações" })).toBeVisible();
    await expect(row(page, "ready").getByRole("combobox")).toBeDisabled();
  });

  test("label com espaço é recusada; descartar volta ao salvo", async ({ page, request }) => {
    const { world, tenant } = await setup(request);
    await world.connectIntegration(tenant, "jira");
    await world.signIn(page, tenant.people.admin!);
    await page.goto("/mapeamento-de-status");
    const ready = row(page, "ready");
    await ready.getByRole("textbox").fill("em analise");
    await ready.getByRole("textbox").press("Enter");
    await expect(ready).toContainText("Label inválida: sem espaços e com até 100 caracteres.");
    await ready.getByRole("textbox").fill("");

    await ready.getByRole("combobox").selectOption({ label: "Em análise" });
    await page.getByRole("button", { name: "Descartar alterações" }).click();
    await expect(ready.getByRole("combobox")).toHaveValue("");
  });

  test("PO edita o mapeamento sem o link para Integrações", async ({ page, request }) => {
    const { world, tenant } = await setup(request);
    const po = await world.addPerson(tenant, "po", "po");
    await world.signIn(page, po);
    await page.goto("/mapeamento-de-status");
    await expect(
      page.getByRole("heading", { level: 1, name: "Mapeamento de status" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Ir para Integrações" })).toHaveCount(0);
    const done = row(page, "done");
    await done.getByRole("textbox").fill("entregue");
    await done.getByRole("textbox").press("Enter");
    await page.getByRole("button", { name: "Salvar" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Mapeamento salvo." })).toBeVisible();
  });

  test("acessibilidade: sem violações sérias (claro, escuro e com erro)", async ({
    page,
    request,
  }) => {
    const { world, tenant } = await setup(request);
    await world.connectIntegration(tenant, "jira");
    await world.signIn(page, tenant.people.admin!);
    for (const scheme of ["light", "dark"] as const) {
      await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
      await page.goto("/mapeamento-de-status");
      await expect(page.getByText("12 estados")).toBeVisible();
      await expectNoSeriousViolations(page, `mapeamento (${scheme})`);
    }
    await row(page, "quality_check")
      .getByRole("button", { name: /^Remover label/ })
      .click();
    await page.getByRole("button", { name: "Salvar" }).click();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "Escolha um status ou informe ao menos uma label." }),
    ).toBeVisible();
    await expectNoSeriousViolations(page, "mapeamento com erro");
  });
});
