// Feature 007 — telas Ativar o terminal (/cli/ativar), Meus dispositivos e a ação "Dispositivos" de Usuários e
// papéis (mockups aprovados em design/telas/ativar-cli.html, meus-dispositivos.html e usuarios-e-papeis.html).
import AxeBuilder from "@axe-core/playwright";
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import postgres from "postgres";
import { World, type Person, type TenantFixture } from "../support/world.js";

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

async function expectNoSeriousViolations(page: Page, label: string) {
  // Fora de qualquer botão: o hover do botão primário fica em 4,46:1 (AGENTS.md).
  await page.mouse.move(0, 0);
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, `${label}: ${serious.map((v) => `${v.id}: ${v.help}`).join("; ")}`).toEqual([]);
}

async function setup(request: APIRequestContext) {
  const world = new World(request, db, sql);
  const tenant: TenantFixture = await world.createTenant("Acme");
  const ana = await world.addPerson(tenant, "ana", "developer");
  return { world, tenant, ana };
}

async function startDeviceFlow(world: World, clientLabel = "notebook-ana") {
  const started = await world.call<{ deviceCode: string; userCode: string }>(
    "POST",
    "/cli/device-authorizations",
    { body: { clientLabel, pluginVersion: "0.1.0" } },
  );
  expect(started.status).toBe(201);
  return started.body;
}

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const alert = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });

test("Ativar o terminal: informar o código, conferir a máquina e confirmar", async ({
  page,
  request,
}) => {
  const { world, tenant, ana } = await setup(request);
  const { userCode, deviceCode } = await startDeviceFlow(world);
  await world.signIn(page, ana);

  await page.goto("/cli/ativar");
  await expect(heading(page, "Ativar o terminal")).toBeVisible();
  await expect(page.getByText("Confirme o código exibido no seu terminal.")).toBeVisible();
  await expect(page.getByText("São 8 letras e números, no formato ABCD-1234.")).toBeVisible();

  // Aceita o código como a pessoa digita: minúsculas e sem o hífen.
  await page.getByLabel("Código", { exact: true }).fill(userCode.toLowerCase().replace("-", ""));
  await page.getByRole("button", { name: "Continuar", exact: true }).click();

  const summary = page.getByRole("region", { name: "Confirmar o terminal" });
  await expect(summary.getByText(userCode, { exact: true })).toBeVisible();
  await expect(summary.getByText("notebook-ana", { exact: true })).toBeVisible();
  await expect(summary.getByText("0.1.0", { exact: true })).toBeVisible();
  await expect(summary.getByText(tenant.name, { exact: true })).toBeVisible();
  // Uma empresa só: não pergunta.
  await expect(page.getByText("Para qual empresa você quer conectar este terminal?")).toHaveCount(
    0,
  );
  await expect(
    summary.getByText(
      "Só confirme se foi você quem rodou /issue-pilot:login neste computador. Quem confirma dá ao terminal o mesmo acesso que você tem no Issue-Pilot.",
    ),
  ).toBeVisible();

  await summary.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pronto! Volte ao terminal." })).toBeVisible();
  await expect(page.getByRole("link", { name: "Meus dispositivos" }).last()).toHaveAttribute(
    "href",
    "/meus-dispositivos",
  );

  const issued = await world.call("POST", "/cli/tokens", { body: { deviceCode } });
  expect(issued.status).toBe(201);
});

test("Ativar o terminal: código inválido, já confirmado e cancelar", async ({ page, request }) => {
  const { world, ana } = await setup(request);
  await world.signIn(page, ana);

  await page.goto("/cli/ativar");
  await page.getByLabel("Código", { exact: true }).fill("ZZZZ-0000");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await expect(page.getByText("Código inválido ou expirado.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Código", { exact: true })).toHaveValue("ZZZZ-0000");
  await expect(page.getByLabel("Código", { exact: true })).toHaveAttribute("aria-invalid", "true");

  // Texto que nem tem a forma de um código.
  await page.getByLabel("Código", { exact: true }).fill("abc");
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await expect(page.getByText("Código inválido ou expirado.", { exact: true })).toBeVisible();

  // Cancelar volta ao campo do código sem confirmar nada.
  const pending = await startDeviceFlow(world);
  await page.goto(`/cli/ativar?code=${pending.userCode}`);
  await page.getByRole("link", { name: "Cancelar", exact: true }).click();
  await expect(page.getByLabel("Código", { exact: true })).toHaveValue("");
  expect(
    (await world.call("POST", "/cli/tokens", { body: { deviceCode: pending.deviceCode } })).body,
  ).toMatchObject({ code: "AUTHORIZATION_PENDING" });

  // Código que já foi confirmado (outra aba, ou outra pessoa).
  const approved = await world.call(
    "POST",
    `/cli/device-authorizations/${pending.userCode}/approve`,
    { token: ana.token, body: {} },
  );
  expect(approved.status).toBe(204);
  await page.goto(`/cli/ativar?code=${pending.userCode}`);
  await expect(alert(page, "Este código já foi confirmado.")).toBeVisible();
  await expect(
    page.getByText(
      "Se não foi você, rode /issue-pilot:login de novo no terminal para gerar outro código.",
    ),
  ).toBeVisible();
  await page.getByRole("link", { name: "Informar outro código" }).click();
  await expect(page.getByLabel("Código", { exact: true })).toBeVisible();
});

test("Ativar o terminal: quem está em duas empresas escolhe uma", async ({ page, request }) => {
  const { world, tenant, ana } = await setup(request);
  const globex = await world.createTenant("Globex");
  await world.addSamePerson(globex, "ana", "developer", ana);
  const { userCode, deviceCode } = await startDeviceFlow(world);
  await world.signIn(page, ana);

  await page.goto(`/cli/ativar?code=${userCode}`);
  const group = page.getByRole("group", {
    name: "Para qual empresa você quer conectar este terminal?",
  });
  // A empresa da sessão vem marcada.
  await expect(group.getByRole("radio", { name: /^Acme/ })).toBeChecked();
  await expect(group.getByText("empresa em que você está agora")).toBeVisible();
  await group.getByRole("radio", { name: "Globex", exact: true }).check();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pronto! Volte ao terminal." })).toBeVisible();

  const issued = await world.call<{ tenant: { id: string } }>("POST", "/cli/tokens", {
    body: { deviceCode },
  });
  expect(issued.body.tenant.id).toBe(globex.id);
  expect(issued.body.tenant.id).not.toBe(tenant.id);
});

test("Meus dispositivos: lista, revoga com confirmação e mostra o estado vazio", async ({
  page,
  request,
}) => {
  const { world, tenant, ana } = await setup(request);
  await world.signIn(page, ana);

  await page.goto("/meus-dispositivos");
  await expect(heading(page, "Meus dispositivos")).toBeVisible();
  await expect(
    page.getByText(
      "Computadores conectados à sua conta pelo /issue-pilot:login no Claude Code. Revogue um dispositivo que você não usa mais ou não reconhece.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Nenhum dispositivo conectado.")).toBeVisible();
  await expect(
    page.getByText("Rode /issue-pilot:login no Claude Code para conectar um computador."),
  ).toBeVisible();
  // O item do menu aparece para qualquer papel.
  await expect(
    page.getByRole("navigation", { name: "Menu principal" }).getByRole("link", {
      name: "Meus dispositivos",
    }),
  ).toHaveAttribute("aria-current", "page");

  const notebook = await world.issueCliToken(ana, "notebook-ana");
  await world.issueCliToken(ana, "desktop-ana");
  // Dispositivo de outra pessoa do tenant não aparece.
  await world.issueCliToken(tenant.people.admin!, "notebook-do-admin");
  // Um uso do token preenche "Último uso".
  expect((await world.call("GET", "/me", { token: notebook.token })).status).toBe(200);

  await page.reload();
  const table = page.getByRole("region", { name: "Dispositivos conectados" });
  for (const column of ["Dispositivo", "Conectado em", "Último uso", "Expira em"]) {
    await expect(table.getByRole("columnheader", { name: column })).toBeVisible();
  }
  const rows = table.getByRole("row");
  // Cabeçalho + dois dispositivos, o mais recente primeiro.
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText("desktop-ana");
  await expect(rows.nth(1)).toContainText("Plugin 0.1.0");
  await expect(rows.nth(1)).toContainText("Nunca usado");
  await expect(rows.nth(2)).toContainText("notebook-ana");
  await expect(rows.nth(2)).not.toContainText("Nunca usado");
  await expect(table.getByText("notebook-do-admin")).toHaveCount(0);

  // Cancelar não revoga.
  await table.getByRole("button", { name: "Revogar notebook-ana" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Revogar dispositivo" });
  await expect(
    dialog.getByText(
      "O computador notebook-ana vai precisar rodar /issue-pilot:login de novo para usar o Issue-Pilot. Deseja continuar?",
    ),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect((await world.call("GET", "/me", { token: notebook.token })).status).toBe(200);

  await table.getByRole("button", { name: "Revogar notebook-ana" }).click();
  await dialog.getByRole("button", { name: "Revogar", exact: true }).click();
  await expect(toast(page, "Dispositivo revogado.")).toBeVisible();
  await expect(table.getByText("notebook-ana")).toHaveCount(0);
  await expect(table.getByText("desktop-ana")).toBeVisible();
  const blocked = await world.call("GET", "/me", { token: notebook.token });
  expect(blocked.body).toMatchObject({ code: "TOKEN_REVOKED" });
});

test("Usuários e papéis: o Tenant Admin vê e revoga os dispositivos de uma pessoa", async ({
  page,
  request,
}) => {
  const { world, tenant, ana } = await setup(request);
  const bia = await world.addPerson(tenant, "bia", "developer");
  const issued = await world.issueCliToken(ana, "notebook-ana");
  await world.signIn(page, tenant.people.admin!);
  await page.goto("/usuarios");

  async function openDevices(person: Person) {
    await page.getByRole("button", { name: `Mais ações para ${person.name}` }).click();
    await page.getByRole("menuitem", { name: "Dispositivos" }).click();
    return page.getByRole("dialog", { name: `Dispositivos de ${person.name}` });
  }

  const empty = await openDevices(bia);
  await expect(empty.getByText("Nenhum dispositivo conectado.")).toBeVisible();
  await empty.getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(empty).toBeHidden();

  const dialog = await openDevices(ana);
  await expect(
    dialog.getByText(`Computadores que ${ana.name} conectou pelo /issue-pilot:login.`),
  ).toBeVisible();
  const row = dialog.getByRole("row").filter({ hasText: "notebook-ana" });
  await expect(row).toContainText("Plugin 0.1.0");
  await expect(row).toContainText("Nunca usado");

  await row.getByRole("button", { name: "Revogar notebook-ana" }).click();
  const confirm = dialog.getByRole("alertdialog", { name: "Confirmar revogação" });
  await expect(confirm).toContainText(
    `Revogar notebook-ana? ${ana.name} vai precisar rodar /issue-pilot:login de novo neste computador.`,
  );
  await confirm.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(confirm).toBeHidden();
  expect((await world.call("GET", "/me", { token: issued.token })).status).toBe(200);

  await row.getByRole("button", { name: "Revogar notebook-ana" }).click();
  await confirm.getByRole("button", { name: "Revogar", exact: true }).click();
  await expect(dialog.getByText("Nenhum dispositivo conectado.")).toBeVisible();
  await expect(toast(page, "Dispositivo revogado.")).toBeVisible();
  expect((await world.call("GET", "/me", { token: issued.token })).body).toMatchObject({
    code: "TOKEN_REVOKED",
  });
});

test("quem não tem users.manage não chega à ação Dispositivos", async ({ page, request }) => {
  const { world, ana } = await setup(request);
  await world.signIn(page, ana);
  await page.goto("/usuarios");
  await expect(page.getByText("Você não tem permissão para esta ação.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Mais ações/ })).toHaveCount(0);
});

test("acessibilidade das telas novas, nos temas claro e escuro", async ({ page, request }) => {
  const { world, tenant, ana } = await setup(request);
  const globex = await world.createTenant("Globex");
  await world.addSamePerson(globex, "ana", "developer", ana);
  await world.issueCliToken(ana, "notebook-ana");

  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
    await world.signIn(page, ana);

    await page.goto("/cli/ativar?code=ZZZZ-0000");
    await expect(page.getByText("Código inválido ou expirado.", { exact: true })).toBeVisible();
    await expectNoSeriousViolations(page, `código inválido (${scheme})`);

    const { userCode } = await startDeviceFlow(world);
    await page.goto(`/cli/ativar?code=${userCode}`);
    await expect(page.getByRole("radio", { name: "Globex", exact: true })).toBeVisible();
    await expectNoSeriousViolations(page, `confirmar (${scheme})`);
    await page.getByRole("button", { name: "Confirmar", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Pronto! Volte ao terminal." })).toBeVisible();
    await expectNoSeriousViolations(page, `confirmado (${scheme})`);
    await page.goto(`/cli/ativar?code=${userCode}`);
    await expect(alert(page, "Este código já foi confirmado.")).toBeVisible();
    await expectNoSeriousViolations(page, `já confirmado (${scheme})`);

    await page.goto("/meus-dispositivos");
    await expect(heading(page, "Meus dispositivos")).toBeVisible();
    await expectNoSeriousViolations(page, `meus dispositivos (${scheme})`);
    await page.getByRole("button", { name: "Revogar notebook-ana" }).click();
    await expect(page.getByRole("alertdialog", { name: "Revogar dispositivo" })).toBeVisible();
    await expectNoSeriousViolations(page, `revogar dispositivo (${scheme})`);
    await page.keyboard.press("Escape");

    await world.signIn(page, tenant.people.admin!);
    await page.goto("/usuarios");
    await page.getByRole("button", { name: `Mais ações para ${ana.name}` }).click();
    await page.getByRole("menuitem", { name: "Dispositivos" }).click();
    const dialog = page.getByRole("dialog", { name: `Dispositivos de ${ana.name}` });
    await dialog.getByRole("button", { name: "Revogar notebook-ana" }).click();
    await expect(dialog.getByRole("alertdialog", { name: "Confirmar revogação" })).toBeVisible();
    await expectNoSeriousViolations(page, `dispositivos do usuário (${scheme})`);
  }
});

test("em largura de celular as telas novas não ganham rolagem horizontal", async ({
  page,
  request,
}) => {
  const { world, tenant, ana } = await setup(request);
  await world.issueCliToken(ana, "notebook-ana");
  await page.setViewportSize({ width: 375, height: 760 });
  const fits = () =>
    page.evaluate(
      "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1",
    );

  await world.signIn(page, ana);
  const { userCode } = await startDeviceFlow(world);
  await page.goto(`/cli/ativar?code=${userCode}`);
  await expect(page.getByRole("button", { name: "Confirmar", exact: true })).toBeVisible();
  expect(await fits(), "ativar").toBe(true);

  await page.goto("/meus-dispositivos");
  const table = page.getByRole("region", { name: "Dispositivos conectados" });
  await expect(table.getByText("notebook-ana")).toBeVisible();
  // Como no mockup, "Expira em" some no celular; o botão de revogar continua alcançável.
  await expect(table.getByRole("columnheader", { name: "Expira em" })).toBeHidden();
  expect(await fits(), "meus dispositivos").toBe(true);

  await world.signIn(page, tenant.people.admin!);
  await page.goto("/usuarios");
  await page.getByRole("button", { name: `Mais ações para ${ana.name}` }).click();
  await page.getByRole("menuitem", { name: "Dispositivos" }).click();
  await expect(
    page.getByRole("dialog", { name: `Dispositivos de ${ana.name}` }).getByText("notebook-ana"),
  ).toBeVisible();
  expect(await fits(), "dispositivos do usuário").toBe(true);
});
